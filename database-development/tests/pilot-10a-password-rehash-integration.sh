#!/usr/bin/env bash
set -euo pipefail

tests_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
runner="$tests_dir/pilot-9a-security-hardening-integration.sh"

exec bash -c "$(
cat "$runner"
printf '\n'
cat <<'EXTRA'

echo "===== APPLY MIGRATION 020 ====="

"$bindir/psql" -X -v ON_ERROR_STOP=1 \
  -f "$root_dir/migrations/020_trainer_password_rehash.sql"

echo "===== PREPARE DISPOSABLE TRAINER FIXTURES ====="

awk '
  /^DO \$security\$$/ { found=1; exit }
  { print }
  END { if (!found) exit 1 }
' "$tests_dir/trainer-clients.sql" > "$base/rehash-fixtures.sql"

echo "===== PASSWORD REHASH BEHAVIOR TESTS ====="

"$bindir/psql" -X -v ON_ERROR_STOP=1 \
  -f "$base/shadow.sql" \
  -c 'BEGIN' \
  -f "$base/rehash-fixtures.sql" \
  -f "$tests_dir/trainer-password-rehash.sql" \
  -c 'ROLLBACK'

echo "===== FINAL SECURITY COUNTS ====="

"$bindir/psql" -X -U "$admin" -d "$database" \
  -v ON_ERROR_STOP=1 <<'SQL'

DO $check$
DECLARE
  total_count integer;
  definer_count integer;
  app_count integer;
  public_count integer;
BEGIN
  SELECT
    count(*),
    count(*) FILTER (WHERE p.prosecdef),
    count(*) FILTER (
      WHERE has_function_privilege(
        'trainercrm_app',p.oid,'EXECUTE'
      )
    ),
    count(*) FILTER (
      WHERE has_function_privilege(
        'public',p.oid,'EXECUTE'
      )
    )
  INTO total_count,definer_count,app_count,public_count
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname IN ('booking','authn');

  IF total_count <> 44 OR
     definer_count <> 43 OR
     app_count <> 22 OR
     public_count <> 0
  THEN
    RAISE EXCEPTION 'Unexpected function security counts';
  END IF;

  RAISE NOTICE 'PASS: 44 functions, 43 definers, 22 app, 0 PUBLIC';
END
$check$;

SQL


echo "===== CONCURRENT PASSWORD REHASH TEST ====="

"$bindir/psql" -X -v ON_ERROR_STOP=1 \
    -f "$base/rehash-fixtures.sql"

python3 "$tests_dir/trainer-password-rehash-race.py" \
    "$bindir/psql" "$admin" "$database" "$base"

echo "PASS: migration 020 password rehash integration completed."

EXTRA
)" "$runner"
