#!/usr/bin/env bash
# Starts a local Postgres 16 for development and tests (no Docker needed).
# Production uses the company's own managed Postgres; see docs/deployment.md.
set -euo pipefail
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
DATA=${OS_PGDATA:-/var/lib/omni-pg/data}
PORT=${OS_PGPORT:-54329}
if pg_isready -q -h 127.0.0.1 -p "$PORT"; then exit 0; fi
if [ ! -d "$DATA" ]; then
  mkdir -p "$(dirname "$DATA")" && chown postgres "$(dirname "$DATA")"
  su postgres -c "$PGBIN/initdb -D $DATA -U postgres --auth=trust -E UTF8" >/dev/null
fi
rm -f "$DATA/postmaster.pid"
su postgres -c "$PGBIN/pg_ctl -D $DATA -o '-p $PORT -k /tmp' -l $(dirname "$DATA")/log start" >/dev/null
for _ in $(seq 1 20); do pg_isready -q -h 127.0.0.1 -p "$PORT" && break; sleep 0.5; done
for db in omni_os omni_os_test; do
  psql -h 127.0.0.1 -p "$PORT" -U postgres -tAc "select 1 from pg_database where datname='$db'" | grep -q 1 || createdb -h 127.0.0.1 -p "$PORT" -U postgres "$db"
done
