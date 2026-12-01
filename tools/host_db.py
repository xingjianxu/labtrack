"""Connect psql using libpq fields. Keep credentials out of argv and diagnostics."""
import os
import subprocess
from urllib.parse import parse_qsl, unquote, urlsplit


def database_name(url):
    parts = urlsplit(url)
    if parts.scheme not in ("postgres", "postgresql") or not parts.path.startswith("/"):
        raise ValueError("expected a PostgreSQL database URL")
    return unquote(parts.path[1:])


def query(url, sql):
    parts = urlsplit(url)
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    pg = {
        "PGDATABASE": database_name(url),
        "PGUSER": unquote(parts.username or ""),
        "PGPASSWORD": unquote(parts.password or ""),
        "PGHOST": parts.hostname,
        "PGPORT": str(parts.port) if parts.port else None,
        "PGCONNECT_TIMEOUT": "5",
        "PGCLIENTENCODING": "UTF8",
    }
    for key, value in parse_qsl(parts.query, strict_parsing=True):
        if key not in ("host", "port", "sslmode", "sslrootcert"):
            raise ValueError("unsupported database URL option")
        pg["PG" + key.upper()] = value
    env.update({key: value for key, value in pg.items() if value})
    result = subprocess.run(
        ["psql", "-XAtqw", "-v", "ON_ERROR_STOP=1", "-c", sql],
        env=env, text=True, capture_output=True,
    )
    if result.returncode:
        raise RuntimeError(f"PostgreSQL operation failed on {pg['PGDATABASE']} (psql {result.returncode})")
    return result.stdout.strip()
