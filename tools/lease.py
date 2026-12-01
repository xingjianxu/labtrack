"""Allocate a host test database, a private file tree and one loopback port."""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
from urllib.parse import urlsplit
import uuid

from host_db import database_name, query

ROOT = Path("/data/labtrack/test")


def checked_directory(path):
    if path.resolve(strict=True) != path or not path.is_dir():
        raise ValueError("unexpected test directory path")
    if path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077:
        raise ValueError("test directory must be private and owned by this user")


@contextmanager
def reserve_port():
    checked_directory(ROOT)
    for port in range(15102, 15110):
        with (ROOT / f".port-{port}").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with socket.socket() as probe:
                    probe.bind(("127.0.0.1", port))
            except (BlockingIOError, OSError):
                continue
            yield port
            return
    raise RuntimeError("no available test port between 15102 and 15109")


def admin_url():
    url = os.environ.get("LABTRACK_TEST_ADMIN_URL", "")
    if database_name(url) != "postgres":
        raise ValueError("test administration must connect to the postgres maintenance database")
    if query(url, "SELECT rolcreatedb AND NOT rolsuper FROM pg_roles WHERE rolname=current_user") != "t":
        raise ValueError("expected a dedicated non-superuser test role with CREATEDB")
    return url


def resources(run_id):
    if not re.fullmatch(r"[0-9a-f]{32}", run_id):
        raise ValueError("invalid test run ID")
    checked_directory(ROOT)
    return ROOT / run_id, "labtrack_test_" + run_id


def release(run_id, admin):
    directory, db = resources(run_id)
    runtime_url = urlsplit(admin)._replace(path="/" + db).geturl()
    if os.environ.get("LABTRACK_DATABASE_URL", runtime_url) != runtime_url:
        raise ValueError("configured database differs from the named test lease")
    checked_directory(directory)
    if (directory / "database").read_text().strip() != db:
        raise ValueError("database marker differs from the named test lease")
    marker = f"labtrack-test:{run_id}"
    identity = query(admin, f"""SELECT (pg_get_userbyid(datdba) = current_user)::text || ':' ||
        coalesce(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname='{db}'""")
    if identity:
        if identity != "true:" + marker:
            raise ValueError("test database owner or run marker did not match")
        query(admin, f'DROP DATABASE "{db}"')
    shutil.rmtree(directory)


def clean(run_id):
    directory, db = resources(run_id)
    # Check redirected application environments before touching the lease or the database.
    if "LABTRACK_DATABASE_URL" in os.environ and database_name(os.environ["LABTRACK_DATABASE_URL"]) != db:
        raise ValueError("configured database differs from the named test lease")
    checked_directory(directory)
    with (directory / "lock").open("r") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        release(run_id, admin_url())


def run(command):
    if not command:
        raise ValueError("usage: tools/test-run COMMAND [ARG ...]")
    if "LABTRACK_DATABASE_URL" in os.environ:
        raise ValueError("unset LABTRACK_DATABASE_URL before allocating a fresh test database")
    admin = admin_url()
    run_id = uuid.uuid4().hex
    directory, db = resources(run_id)
    with reserve_port() as port:
        directory.mkdir(mode=0o700)
        with (directory / "lock").open("x") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            try:
                (directory / "database").write_text(db + "\n")
                for name in ("uploads", "backups", "output"):
                    (directory / name).mkdir()
            except BaseException:
                shutil.rmtree(directory)
                raise
            # A disconnected CREATE may already have committed on PostgreSQL.
            # Retain the named directory for recovery until the exact database
            # and its ownership marker can be checked.
            print(f"lease {run_id} database={db} port={port} files={directory}", flush=True)
            query(admin, f'CREATE DATABASE "{db}" TEMPLATE template0')
            query(admin, f"""COMMENT ON DATABASE "{db}" IS 'labtrack-test:{run_id}'""")
            try:
                env = {k: v for k, v in os.environ.items() if not k.startswith(("LABTRACK_TLS_", "PG"))}
                env.update(
                    LABTRACK_RUN_ID=run_id,
                    LABTRACK_SERVICE_NAME=f"labtrack-test-{run_id}",
                    LABTRACK_DATABASE_URL=urlsplit(admin)._replace(path="/" + db).geturl(),
                    LABTRACK_BIND=f"127.0.0.1:{port}",
                    LABTRACK_PUBLIC_URL=f"http://127.0.0.1:{port}/",
                    LABTRACK_WEB_DIR=os.environ.get("LABTRACK_WEB_DIR", str(Path.cwd() / "apps/web/dist")),
                    LABTRACK_UPLOAD_DIR=str(directory / "uploads"),
                    LABTRACK_BACKUP_DIR=str(directory / "backups"),
                    LABTRACK_OUTPUT_DIR=str(directory / "output"),
                )
                with subprocess.Popen(command, env=env, start_new_session=True) as child:
                    def forward(signum, _frame):
                        try:
                            os.killpg(child.pid, signum)
                        except ProcessLookupError:
                            pass
                    handlers = {sig: signal.signal(sig, forward) for sig in (signal.SIGTERM, signal.SIGINT)}
                    try:
                        return child.wait()
                    finally:
                        for sig, handler in handlers.items():
                            signal.signal(sig, handler)
            finally:
                release(run_id, admin)


def main(clean_only=False):
    os.umask(0o077)
    try:
        if clean_only:
            if len(sys.argv) != 2:
                raise ValueError("usage: tools/test-clean RUN_ID")
            clean(sys.argv[1])
            return 0
        status = run(sys.argv[1:])
        return 128 - status if status < 0 else status
    except BlockingIOError:
        print("test lease is active", file=sys.stderr)
    except (OSError, ValueError, RuntimeError) as exc:
        print(exc, file=sys.stderr)
    return 1
