"""Build and activate verified commits on the shared LabTrack development host."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import time

STATE = Path("/data/labtrack/dev")
PUBLIC = "https://wlab.132140.xyz:15101"


def checked_sha(value):
    if not re.fullmatch(r"[0-9a-f]{40}", value):
        raise ValueError("supply a full lowercase Git commit SHA")
    return value


def git(repo, *args):
    return subprocess.check_output(["git", "-C", repo, *args], text=True).strip()


def ancestor(repo, old, new):
    result = subprocess.run(["git", "-C", repo, "merge-base", "--is-ancestor", old, new])
    if result.returncode not in (0, 1):
        result.check_returncode()
    return result.returncode == 0


def build(repo, state, target):
    releases = state / "releases"
    releases.mkdir(exist_ok=True)
    release = releases / target
    ready = release / ".release-ready"
    if ready.is_file():
        if ready.read_text().strip() != target or git(release, "rev-parse", "HEAD") != target:
            raise ValueError("release checkout differs from its SHA")
        return release
    # A checkout's absolute path can be embedded in built tools. Create it in
    # its final directory and publish readiness only after all commands succeed.
    building = release / ".release-building"
    if release.exists():
        if release.is_symlink() or not building.is_file() or building.read_text().strip() != target:
            raise ValueError("unrecognized incomplete release directory")
        shutil.rmtree(release)
    release.mkdir()
    building.write_text(target + "\n")
    try:
        git(release, "init", "-q")
        git(release, "fetch", "--no-tags", "--depth=1", str(repo), target)
        git(release, "checkout", "-q", "--detach", "FETCH_HEAD")
        if git(release, "rev-parse", "HEAD") != target:
            raise ValueError("unexpected release checkout")
        env = {k: v for k, v in os.environ.items() if not k.startswith(("LABTRACK_", "PG"))}
        env["CARGO_TARGET_DIR"] = str(state / "cargo-target")
        subprocess.run([release / "tools/build-release"], cwd=release, env=env, check=True)
        ready.write_text(target + "\n")
        building.unlink()
    except BaseException:
        shutil.rmtree(release)
        raise
    return release


def pc(release, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("PC_", "LABTRACK_", "PG"))}
    env["PC_ADDRESS"] = "127.0.0.1"
    subprocess.run(["pnpm", "exec", "pcwrap", *args], cwd=release, env=env, check=True)


def up(release):
    pc(release, "up", "-D", "--address", "127.0.0.1")


def listening(port):
    with socket.socket() as probe:
        probe.settimeout(0.5)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def supervisor():
    """Identify the local listener by executable and checkout, even if Axum failed."""
    sockets = subprocess.check_output(["ss", "-Hltnp", "sport = :15100"], text=True).strip()
    if not sockets:
        return None
    pid = re.search(r'127\.0\.0\.1:15100\s+.*"process-compose",pid=(\d+),', sockets)
    if not pid or "\n" in sockets:
        raise RuntimeError("unexpected control listener on port 15100")
    return Path(f"/proc/{pid[1]}/cwd").resolve(strict=True)


def down(release):
    if supervisor() != release:
        raise RuntimeError("refusing to stop a supervisor from another checkout")
    pc(release, "process", "get", "labtrack", "--address", "127.0.0.1")
    pc(release, "down", "--address", "127.0.0.1")
    for _ in range(100):
        if not any(listening(port) for port in (15100, 15101)):
            return
        time.sleep(0.1)
    raise RuntimeError("previous supervisor or service still listening")


def fetch(path):
    return subprocess.check_output([
        "curl", "--fail", "--silent", "--noproxy", "*", "--max-time", "4",
        "--resolve", "wlab.132140.xyz:15101:127.0.0.1", PUBLIC + path,
    ])


def verify_live(release):
    deadline = time.monotonic() + 25
    while True:
        try:
            health = json.loads(fetch("/api/health"))
            if health["status"] == "ok" and health["sha"] == release.name:
                break
        except (subprocess.CalledProcessError, ValueError, KeyError):
            pass
        if time.monotonic() >= deadline:
            raise RuntimeError(f"health did not report {release.name}")
        time.sleep(0.25)
    if json.loads(fetch("/api/version")).get("sha") != release.name:
        raise RuntimeError("version endpoint differs from the selected release")
    web = release / "apps/web/dist"
    if fetch("/") != (web / "index.html").read_bytes():
        raise RuntimeError("shared index differs from release artifact")
    assets = sorted((web / "assets").glob("*.js"))
    if not assets or any(fetch("/assets/" + path.name) != path.read_bytes() for path in assets):
        raise RuntimeError("shared JavaScript differs from release artifact")


def switch(state, release):
    link = state / ".next-current"
    link.unlink(missing_ok=True)
    link.symlink_to(release.relative_to(state))
    link.replace(state / "current")


def verify_current(release, *, allow_start):
    owner = supervisor()
    if owner is None and allow_start and not listening(15101):
        # A host reboot stops the detached supervisor. Resume only the last
        # verified checkout while both its service and control ports are free.
        up(release)
    elif owner != release:
        raise RuntimeError("expected current release to own the shared supervisor")
    verify_live(release)


def rollback(state, previous, candidate):
    # Keep current on the last verified release even if stopping the candidate
    # or relaunching the old supervisor needs another attempt.
    if previous:
        switch(state, previous)
    else:
        (state / "current").unlink(missing_ok=True)
    owner = supervisor()
    if owner == candidate:
        down(candidate)
        owner = None
    if owner is not None and owner != previous:
        raise RuntimeError("another checkout owns the shared control listener")
    if previous:
        if owner is None:
            up(previous)
        verify_live(previous)
    (state / "activating.json").unlink()


def recover(state):
    journal = state / "activating.json"
    transaction = json.loads(journal.read_text())
    releases = state / "releases"
    candidate = releases / checked_sha(transaction["candidate"])
    previous = releases / checked_sha(transaction["previous"]) if transaction["previous"] else None
    current = state / "current"
    if current.is_symlink() and current.resolve() == candidate:
        # The switch committed; the deployer exited before clearing its journal.
        verify_current(candidate, allow_start=True)
        journal.unlink()
    else:
        rollback(state, previous, candidate)


def activate(state, previous, candidate):
    journal = state / "activating.json"
    pending = state / ".activating.tmp"
    pending.write_text(json.dumps({"previous": previous.name if previous else None, "candidate": candidate.name}))
    pending.replace(journal)
    try:
        if previous:
            down(previous)
        up(candidate)
        verify_live(candidate)
        switch(state, candidate)
    except BaseException:
        rollback(state, previous, candidate)
        raise
    journal.unlink()


def prune_releases(state, current):
    releases = state / "releases"
    pointer = state / "current"
    if ((state / "activating.json").exists() or releases.is_symlink()
            or current.parent != releases or not pointer.is_symlink()
            or pointer.resolve(strict=True) != current):
        raise RuntimeError("release cleanup requires a completed activation")

    for release in sorted(releases.iterdir()):
        if release == current or release.is_symlink() or not release.is_dir():
            continue
        if re.fullmatch(r"\.deleting-[0-9a-f]{40}", release.name):
            shutil.rmtree(release)
            continue
        if not re.fullmatch(r"[0-9a-f]{40}", release.name):
            continue
        markers = (release / name for name in (".release-ready", ".release-building"))
        if not any(not marker.is_symlink() and marker.is_file()
                   and marker.read_bytes().strip() == release.name.encode("ascii") for marker in markers):
            continue
        # The renamed directory remains recognizable if deletion is interrupted.
        shutil.rmtree(release.rename(releases / f".deleting-{release.name}"))

    for log in state.glob("build-*.log"):
        if (log.name != f"build-{current.name}.log" and re.fullmatch(r"build-[0-9a-f]{40}\.log", log.name)
                and not log.is_symlink() and log.is_file()):
            log.unlink()


def deploy(repo, state, target, required, build_only):
    checked_sha(target)
    checked_sha(required)
    with (state / "deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        git(repo, "fetch", "--no-tags", "origin", "+refs/heads/master:refs/remotes/origin/master")
        if not ancestor(repo, target, "refs/remotes/origin/master") or not ancestor(repo, required, target):
            raise ValueError("target must belong to origin/master and contain the required merge")
        if (state / "activating.json").exists():
            if build_only:
                raise RuntimeError("interrupted activation requires a deployment retry")
            recover(state)
        current = state / "current"
        previous = None
        if current.is_symlink():
            previous = current.resolve(strict=True)
            checked_sha(previous.name)
            if previous.parent != state / "releases":
                raise ValueError("current points outside the release directory")
            verify_current(previous, allow_start=not build_only)
            if ancestor(repo, target, previous.name):
                if not build_only:
                    prune_releases(state, previous)
                print("already deployed", previous.name)
                return
            if not ancestor(repo, previous.name, target):
                raise ValueError("target diverges from the running release")
        elif current.exists():
            raise ValueError("current must be a release symlink")
        candidate = build(repo, state, target)
        subprocess.run([candidate / "tools/run-dev", "check"], cwd=candidate, check=True)
        pc(candidate, "up", "--dry-run", "--address", "127.0.0.1")
        if build_only:
            print("built", target)
            return
        if previous is None and any(listening(port) for port in (15100, 15101)):
            raise RuntimeError("shared development ports are occupied before first activation")
        if previous and supervisor() != previous:
            raise RuntimeError("running supervisor does not belong to current")
        subprocess.run([candidate / "tools/run-dev", "migrate"], cwd=candidate, check=True)
        activate(state, previous, candidate)
        prune_releases(state, candidate)
        print("deployed", target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", metavar="TARGET_SHA")
    parser.add_argument("--require", metavar="MERGE_SHA")
    parser.add_argument("--build-only", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        deploy(Path(__file__).resolve().parents[1], STATE, args.target, args.require or args.target, args.build_only)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
