#!/usr/bin/env bash
set -euo pipefail

[ "${EUID}" -ne 0 ] && [ "$(id -un)" != postgres ] || { echo 'Run as ordinary unprivileged user' >&2; exit 2; }
for cmd in openssl mktemp chmod id pg_config; do command -v "$cmd" >/dev/null || exit 2; done
bindir="$(pg_config --bindir)"
for cmd in initdb pg_ctl postgres psql; do [ -x "$bindir/$cmd" ] || { echo "Missing PG server tool $cmd" >&2; exit 2; }; done
export PATH="$bindir:$PATH"
tests_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
root_dir="$(CDPATH= cd -- "$tests_dir/.." && pwd)"
base="$(mktemp -d /tmp/trainercrm-security-9a.XXXXXXXX)"
pgdata="$base/pgdata"; socket="$base/socket"; log="$base/pg.log"
chmod 700 "$base"; mkdir "$pgdata" "$socket"; chmod 700 "$pgdata" "$socket"
started=no
cleanup() {
  rc=$?
  trap - EXIT INT TERM
  set +e

  if [ "$started" = yes ]; then
    "$bindir/pg_ctl" -D "$pgdata" -m fast -w stop \
      >/dev/null 2>&1

    "$bindir/pg_ctl" -D "$pgdata" status \
      >/dev/null 2>&1

    pg_status=$?

    if [ "$pg_status" -ne 3 ]; then
      echo 'STOP: PostgreSQL shutdown not verified.' >&2
      printf 'Temporary directory retained: %s\n' "$base" >&2
      exit 1
    fi
  fi

  if ! rm -rf -- "$base"; then
    echo 'STOP: temporary directory cleanup failed.' >&2
    exit 1
  fi

  if [ -e "$base" ]; then
    echo 'STOP: temporary directory still exists.' >&2
    exit 1
  fi

  echo 'Cleanup verified: temporary PostgreSQL stopped and removed.'
  exit "$rc"
}

trap cleanup EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGPASSFILE PGSERVICE PGSERVICEFILE PGOPTIONS
export PGHOST="$socket" PGPORT=5432
admin=trainercrm_registration_cluster_admin
suffix="$(openssl rand -hex 8)"
operator="trainercrm_registration_${suffix}_operator"
database="trainercrm_registration_${suffix}_test"
"$bindir/initdb" -D "$pgdata" --username="$admin" --auth-local=trust --auth-host=reject --no-locale --encoding=UTF8 >/dev/null
started=yes
"$bindir/pg_ctl" -D "$pgdata" -l "$log" -o "-c listen_addresses= -c unix_socket_directories=$socket -c unix_socket_permissions=0700" -w start >/dev/null
"$bindir/psql" -X -U "$admin" -d postgres -v ON_ERROR_STOP=1 -v op="$operator" <<'SQL' >/dev/null
CREATE ROLE trainercrm_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE trainercrm_clients_function_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE trainercrm_login_rate_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE trainercrm_registration_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', :'op') \gexec
SELECT format('GRANT trainercrm_app, trainercrm_clients_function_owner, trainercrm_login_rate_owner, trainercrm_registration_owner TO %I', :'op') \gexec
SQL
"$bindir/psql" -X -U "$admin" -d postgres -v ON_ERROR_STOP=1 -v db="$database" -v op="$operator" <<'SQL' >/dev/null
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'op') \gexec
SQL
export PGDATABASE="$database" PGUSER="$operator"
echo '===== APPLY FRESH MIGRATIONS 001 THROUGH 017 ====='
for n in $(seq -w 1 17); do
  migration=("$root_dir"/migrations/"$(printf '%03d' "$((10#$n))")"_*.sql)
  [ "${#migration[@]}" -eq 1 ] && [ -f "${migration[0]}" ] || { echo "Expected one migration $n" >&2; exit 2; }
  "$bindir/psql" -X -v ON_ERROR_STOP=1 -f "${migration[0]}" > /dev/null
done
echo '===== SEED LEGACY PENDING APPLICATION ====='
"$bindir/psql" -X -U "$admin" -d "$database" -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE trainercrm_app;
SELECT authn.begin_trainer_registration('legacy@example.test', '$scrypt$v=1$N=16384,r=8,p=1$abcdefghijklmnopqrstuv$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN', decode(repeat('a',64),'hex'));
RESET ROLE;
SQL
echo '===== APPLY MIGRATION 018 ====='
"$bindir/psql" -X -v ON_ERROR_STOP=1 -f "$root_dir/migrations/018_trainer_registration_legal.sql"

echo "===== SNAPSHOT FUNCTION METADATA ====="

snapshot_functions() {
    "$bindir/psql" -X -U "$admin" -d "$database" \
        -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT p.oid, n.nspname, p.proname,
       md5((to_jsonb(p) - 'proconfig')::text)
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('booking','authn')
ORDER BY p.oid;
SQL
}

snapshot_functions > "$base/before.txt"

echo "===== APPLY MIGRATION 019 ====="

"$bindir/psql" -X -v ON_ERROR_STOP=1 \
    -f "$root_dir/migrations/019_security_definer_search_path.sql"

snapshot_functions > "$base/after.txt"

diff -u "$base/before.txt" "$base/after.txt"

echo "PASS: function metadata unchanged"

echo "===== PREPARE ISOLATION TESTS ====="

python3 - "$tests_dir" "$base" <<'PY'
from pathlib import Path
import sys

src = Path(sys.argv[1])
dst = Path(sys.argv[2])

checks = {
    "trainer-clients.sql": (
        "IF v_execute_count <> 6 THEN",
        "IF v_execute_count <> 21 THEN"
    ),
    "trainer-appointments.sql": (
        "IF v_count <> 10 THEN",
        "IF v_count <> 21 THEN"
    ),
    "trainer-workouts.sql": (
        "IF v_count <> 14 THEN",
        "IF v_count <> 21 THEN"
    ),
}

for filename, (old, new) in checks.items():
    text = (src / filename).read_text()
    assert text.count(old) == 1, filename
    (dst / filename).write_text(text.replace(old, new))

print("PASS: temporary test copies prepared")
PY

cat > "$base/shadow.sql" <<'SQL'
SET ROLE trainercrm_app;

SELECT DISTINCT format(
    'CREATE TEMP TABLE %I (shadow_marker integer)',
    c.relname
)
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n
    ON n.oid = c.relnamespace
WHERE n.nspname IN ('booking','authn')
  AND c.relkind IN ('r','p')
ORDER BY 1
\gexec

DO $check$
BEGIN
    IF (
        SELECT count(*)
        FROM pg_catalog.pg_class
        WHERE relnamespace = pg_my_temp_schema()
          AND relkind = 'r'
    ) <> 25 THEN
        RAISE EXCEPTION 'Unexpected shadow table count';
    END IF;
    RAISE NOTICE 'PASS: 25 temporary shadow tables';
END
$check$;

RESET ROLE;
SQL

cat > "$base/auth-verify.sql" <<'SQL'
RESET ROLE;

SELECT e.canonical_email AS probe_email
FROM authn.email_identities e
JOIN authn.trainer_password_credentials c
  ON c.email_identity_id = e.id
ORDER BY e.canonical_email
LIMIT 1
\gset

SET ROLE trainercrm_app;

SELECT 1 / CASE WHEN count(*) = 1
               THEN 1 ELSE 0 END
       AS password_lookup_pass
FROM authn.resolve_trainer_password(:'probe_email');

RESET ROLE;
SQL

echo "===== LEGAL REGISTRATION AND AUTHORIZATION ====="

"$bindir/psql" -X -U "$admin" -d "$database" \
    -v ON_ERROR_STOP=1 \
    -f "$base/shadow.sql" \
    -c 'BEGIN' \
    -f "$tests_dir/trainer-registration-legal.sql" \
    -f "$base/auth-verify.sql" \
    -c 'ROLLBACK'

echo "===== CLIENT ISOLATION ====="

"$bindir/psql" -X -v ON_ERROR_STOP=1 \
    -f "$base/shadow.sql" \
    -c 'BEGIN' \
    -f "$base/trainer-clients.sql" \
    -c 'ROLLBACK'

echo "===== APPOINTMENT ISOLATION ====="

"$bindir/psql" -X -v ON_ERROR_STOP=1 \
    -f "$base/shadow.sql" \
    -c 'BEGIN' \
    -f "$base/trainer-appointments.sql" \
    -c 'ROLLBACK'

echo "===== WORKOUT AND WEIGHT ISOLATION ====="

"$bindir/psql" -X -v ON_ERROR_STOP=1 \
    -f "$base/shadow.sql" \
    -c 'BEGIN' \
    -f "$base/trainer-workouts.sql" \
    -f "$tests_dir/trainer-weight-measurements.sql" \
    -c 'ROLLBACK'

echo "===== FINAL SECURITY INVARIANTS ====="

"$bindir/psql" -X -U "$admin" -d "$database" \
    -v ON_ERROR_STOP=1 <<'SQL'

DO $check$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace
        CROSS JOIN LATERAL aclexplode(
            coalesce(p.proacl,acldefault('f',p.proowner))
        ) a
        WHERE n.nspname IN ('booking','authn')
          AND a.grantee=0
          AND a.privilege_type='EXECUTE'
    ) THEN
        RAISE EXCEPTION 'PUBLIC EXECUTE detected';
    END IF;

    IF (
        SELECT count(*)
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname IN ('booking','authn')
          AND has_function_privilege(
              'trainercrm_app',p.oid,'EXECUTE'
          )
    ) <> 21 THEN
        RAISE EXCEPTION 'Unexpected runtime function count';
    END IF;

    RAISE NOTICE 'PASS: final function privileges';
END
$check$;
SQL

echo "PASS: migration 019 security integration completed."
