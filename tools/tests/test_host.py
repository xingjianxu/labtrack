import concurrent.futures
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))


def git(cwd, *args):
    return subprocess.check_output(["git", "-C", cwd, *args], text=True).strip()


def worker(shared):
    """Write independent SQL and file markers, then wait for the other lease."""
    from host_db import query

    assert "PGPORT" not in os.environ, "test command inherited caller PGPORT"
    run_id = os.environ["LABTRACK_RUN_ID"]
    url = os.environ["LABTRACK_DATABASE_URL"]
    upload = Path(os.environ["LABTRACK_UPLOAD_DIR"])
    port = int(os.environ["LABTRACK_BIND"].split(":")[1])
    db = query(url, "SELECT current_database()")
    query(url, f"CREATE TABLE isolation AS SELECT '{run_id}'::text AS marker")
    (upload / "marker").write_text(run_id)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", port))
        listener.listen()
        (shared / run_id).write_text(json.dumps([db, str(upload), port]))
        deadline = time.monotonic() + 30
        while len(list(shared.iterdir())) != 2:
            if time.monotonic() >= deadline:
                raise RuntimeError("second lease did not arrive")
            time.sleep(0.05)
        assert query(url, "SELECT marker FROM isolation") == (upload / "marker").read_text() == run_id
        result = subprocess.run(
            [TOOLS / "test-clean", run_id], capture_output=True, text=True,
            env={**os.environ, "LABTRACK_DATABASE_URL": "postgresql:///labtrack_rebuild_dev"},
        )
        assert result.returncode and "database" in result.stderr, result.stderr


class HostTest(unittest.TestCase):
    def test_two_worktrees_get_distinct_leases_and_only_remove_their_own(self):
        from host_db import query

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shared = root / "results"
            shared.mkdir()
            repo = root / "a"
            repo.mkdir()
            git(repo, "init", "-q")
            git(repo, "-c", "user.name=Fixture", "-c", "user.email=test@localhost",
                "commit", "-qm", "test checkout", "--allow-empty")
            git(repo, "worktree", "add", "--quiet", "--detach", str(root / "b"))
            cmd = [TOOLS / "test-run", sys.executable, "-B", Path(__file__).resolve(), str(shared)]
            with concurrent.futures.ThreadPoolExecutor() as pool:
                runs = [pool.submit(subprocess.run, cmd, cwd=root / tree,
                                    env={**os.environ, "PGPORT": "1"}) for tree in ("a", "b")]
                self.assertEqual([item.result().returncode for item in runs], [0, 0])
            records = [json.loads(path.read_text()) for path in shared.iterdir()]
            self.assertEqual(len(records), 2)
            for a, b in zip(*records):
                self.assertNotEqual(a, b)
            for db, upload, port in records:
                self.assertFalse(Path(upload).parent.exists())
                self.assertIn(port, range(15102, 15110))
                self.assertEqual(query(os.environ["LABTRACK_TEST_ADMIN_URL"],
                                       f"SELECT count(*) FROM pg_database WHERE datname='{db}'"), "0")

    def test_unhealthy_candidate_switches_back_to_previous_release(self):
        import deploy_host

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            previous = root / "releases" / ("a" * 40)
            candidate = root / "releases" / ("b" * 40)
            for release in (previous, candidate):
                release.mkdir(parents=True)
            (root / "current").symlink_to(previous)
            running = [previous]

            def up(release):
                self.assertEqual((root / "current").resolve(), previous)
                running.append(release)

            def down(release):
                self.assertEqual(running.pop(), release)

            def verify(release):
                if running[-1] == candidate:
                    raise RuntimeError("candidate health unavailable")
                self.assertEqual(running, [previous])

            with patch.object(deploy_host, "up", up), patch.object(deploy_host, "down", down), \
                    patch.object(deploy_host, "verify_live", verify), \
                    patch.object(deploy_host, "supervisor", lambda: running[-1] if running else None):
                with self.assertRaisesRegex(RuntimeError, "candidate health"):
                    deploy_host.activate(root, previous, candidate)
            self.assertEqual((root / "current").resolve(), previous)
            self.assertEqual(running, [previous])

    def test_interrupted_cutover_recovers_partial_candidate_before_retry(self):
        import deploy_host

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            old, new = (state / "releases" / (char * 40) for char in "ab")
            for release in (old, new):
                release.mkdir(parents=True)
            (state / "current").symlink_to(old)
            running = [old]

            def up(release):
                running.append(release)
                if release == new:
                    raise RuntimeError("detached launcher failed")

            def down(release):
                if release == new:
                    raise RuntimeError("control temporarily unavailable")
                self.assertEqual(running.pop(), release)

            with patch.object(deploy_host, "supervisor", lambda: running[-1] if running else None), \
                    patch.object(deploy_host, "up", up), patch.object(deploy_host, "down", down), \
                    patch.object(deploy_host, "verify_live", lambda release: self.assertEqual(running, [release])):
                with self.assertRaisesRegex(RuntimeError, "control temporarily unavailable"):
                    deploy_host.activate(state, old, new)
                self.assertEqual((state / "current").resolve(), old)
                self.assertEqual(running, [new])
                with patch.object(deploy_host, "down", lambda release: self.assertEqual(running.pop(), release)):
                    deploy_host.recover(state)
                self.assertEqual(running, [old])
                self.assertFalse((state / "activating.json").exists())

    def test_committed_cutover_restarts_verified_release_after_host_restart(self):
        import deploy_host

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            old, new = (state / "releases" / (char * 40) for char in "ab")
            for release in (old, new):
                release.mkdir(parents=True)
            (state / "current").symlink_to(new)
            journal = state / "activating.json"
            journal.write_text(json.dumps({"previous": old.name, "candidate": new.name}))
            with patch.object(deploy_host, "supervisor", return_value=None), \
                    patch.object(deploy_host, "listening", return_value=False), \
                    patch.object(deploy_host, "up") as start, patch.object(deploy_host, "verify_live") as verify:
                deploy_host.recover(state)
                start.assert_called_once_with(new)
                verify.assert_called_once_with(new)
            self.assertEqual((state / "current").resolve(), new)
            self.assertFalse(journal.exists())

    def test_failed_build_and_stale_deploy_keep_current_healthy(self):
        import deploy_host
        import http.server
        import threading
        from urllib.request import urlopen

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repository = root / "repo"
            repository.mkdir()
            git(repository, "init", "-qb", "master")
            (repository / "tools").mkdir()
            build = repository / "tools/build-release"
            build.write_text("#!/bin/sh\nexit 37\n")
            build.chmod(0o700)
            git(repository, "add", ".")
            def commit():
                git(repository, "-c", "user.name=Fixture", "-c", "user.email=test@localhost",
                    "commit", "-qm", "fixture revision", "--allow-empty")
                return git(repository, "rev-parse", "HEAD")
            older, current, broken = commit(), commit(), commit()
            git(repository, "remote", "add", "origin", str(repository))
            state = root / "dev"
            release = state / "releases" / current
            release.mkdir(parents=True)
            (state / "current").symlink_to(release)

            class Handler(http.server.BaseHTTPRequestHandler):
                def do_GET(self):
                    sha = (state / "current").resolve().name
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(json.dumps({"sha": sha, "status": "ok"}).encode())

                def log_message(self, *args):
                    pass

            from lease import reserve_port
            with reserve_port() as port, http.server.HTTPServer(("127.0.0.1", port), Handler) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                def check(release):
                    with urlopen(f"http://127.0.0.1:{port}/api/health") as response:
                        self.assertEqual(json.load(response)["sha"], release.name)
                try:
                    with patch.object(deploy_host, "verify_live", side_effect=check), \
                            patch.object(deploy_host, "supervisor", return_value=release):
                        with self.assertRaises(subprocess.CalledProcessError) as failed:
                            deploy_host.deploy(repository, state, broken, broken, False)
                        self.assertEqual(failed.exception.returncode, 37)
                        check(release)
                        deploy_host.deploy(repository, state, older, older, False)
                        check(release)
                        self.assertEqual((state / "current").resolve(), release)
                finally:
                    server.shutdown()
                    thread.join()

    def test_deploy_prunes_managed_releases_only_after_verified_switch(self):
        import deploy_host

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            releases = state / "releases"
            old, new, unfinished, unrelated, linked = (releases / (char * 40) for char in "abcde")
            for release, marker in ((old, ".release-ready"), (new, ".release-ready"),
                                    (unfinished, ".release-building"), (unrelated, None)):
                release.mkdir(parents=True)
                if marker:
                    (release / marker).write_text(release.name + "\n")
            (state / "current").symlink_to(old)
            uploads = state / "uploads"
            uploads.mkdir()
            linked.symlink_to(uploads, target_is_directory=True)
            (uploads / "attachment").write_text("keep")
            old_log = state / f"build-{old.name}.log"
            new_log = state / f"build-{new.name}.log"
            old_log.touch()
            new_log.touch()
            running = [old]
            healthy = False

            def verify(release):
                self.assertEqual(running, [release])
                self.assertTrue(old.exists())
                if release == new and not healthy:
                    raise RuntimeError("unhealthy candidate")

            def ancestor(_repo, first, second):
                return first == second or (first, second) == (old.name, new.name) or second == "refs/remotes/origin/master"

            with (
                patch.object(deploy_host, "git"),
                patch.object(deploy_host, "ancestor", side_effect=ancestor),
                patch.object(deploy_host, "build", return_value=new),
                patch.object(deploy_host.subprocess, "run"),
                patch.object(deploy_host, "pc"),
                patch.object(deploy_host, "up", side_effect=running.append),
                patch.object(deploy_host, "down", side_effect=lambda _release: running.pop()),
                patch.object(deploy_host, "verify_live", side_effect=verify),
                patch.object(deploy_host, "supervisor", side_effect=lambda: running[0] if running else None),
            ):
                deploy_host.deploy(state, state, new.name, new.name, True)
                self.assertTrue(old.exists() and unfinished.exists() and old_log.exists())

                with self.assertRaisesRegex(RuntimeError, "unhealthy candidate"):
                    deploy_host.deploy(state, state, new.name, new.name, False)
                self.assertEqual((state / "current").resolve(), old)
                self.assertTrue(old.exists() and new.exists() and unfinished.exists() and old_log.exists())

                healthy = True
                deploy_host.deploy(state, state, new.name, old.name, False)

            self.assertEqual((state / "current").resolve(), new)
            self.assertEqual(set(releases.iterdir()), {new, unrelated, linked})
            self.assertFalse(old_log.exists())
            self.assertTrue(new_log.exists())
            self.assertEqual((uploads / "attachment").read_text(), "keep")

    def test_redeploying_current_retries_an_interrupted_removal(self):
        import deploy_host

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            releases = state / "releases"
            old, current = (releases / (char * 40) for char in "ab")
            old.mkdir(parents=True)
            current.mkdir()
            ready = old / ".release-ready"
            ready.write_text(old.name + "\n")
            (state / "current").symlink_to(current)

            def interrupted(path):
                (path / ready.name).unlink()
                raise OSError("interrupted removal")

            with (
                patch.object(deploy_host, "git"),
                patch.object(deploy_host, "ancestor", return_value=True),
                patch.object(deploy_host, "verify_current") as verify,
            ):
                with patch.object(deploy_host.shutil, "rmtree", side_effect=interrupted):
                    with self.assertRaisesRegex(OSError, "interrupted removal"):
                        deploy_host.deploy(state, state, current.name, current.name, False)
                self.assertEqual((state / "current").resolve(), current)
                deploy_host.deploy(state, state, current.name, current.name, False)

            self.assertEqual(verify.call_count, 2)
            self.assertEqual(list(releases.iterdir()), [current])


if __name__ == "__main__":
    if len(sys.argv) == 2 and Path(sys.argv[1]).is_dir():
        worker(Path(sys.argv[1]))
    else:
        unittest.main()
