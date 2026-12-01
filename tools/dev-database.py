import os
from pathlib import Path
import sys
import ssl

from host_db import database_name, query

url = os.environ["LABTRACK_DATABASE_URL"]
expected = "labtrack_rebuild_dev"
if database_name(url) != expected or query(url, "SELECT current_database()") != expected:
    sys.exit("expected the shared development database labtrack_rebuild_dev")

if sys.argv[1] == "check":
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(os.environ["LABTRACK_TLS_CERT"], os.environ["LABTRACK_TLS_KEY"])

if sys.argv[1] == "migrations":
    versions = sorted(int(path.name.split("_", 1)[0]) for path in Path("migrations").glob("*.sql") if not path.name.endswith(".down.sql"))
    applied = query(url, "SELECT version FROM _sqlx_migrations WHERE success ORDER BY version")
    if not versions or versions != [int(value) for value in applied.splitlines()]:
        sys.exit("applied SQLx versions differ from the release")
    print("database", expected, "migration", versions[-1])
