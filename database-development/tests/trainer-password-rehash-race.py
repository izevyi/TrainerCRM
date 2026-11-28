import os
import subprocess
import sys
import time
from pathlib import Path

psql, admin, database, temp_dir = sys.argv[1:]
base = Path(temp_dir)

command = [
    psql, "-X", "-qAt",
    "-v", "ON_ERROR_STOP=1",
    "-d", database,
]

legacy = (
    "$scrypt$v=1$N=16384,r=8,p=1$"
    "AAAAAAAAAAAAAAAAAAAAAA$"
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
)

strong_a = (
    "$scrypt$v=1$N=131072,r=8,p=1$"
    "AAECAwQFBgcICQoLDA0ODw$"
    "8lwah1tlKW3WvebaeL7iGP_iQYf0FKUz96nvBvV2Oyk"
)

strong_b = strong_a.replace("$8lwah", "$9lwah")

trainer = "12000000-0000-4000-8000-000000000001"


def sql(query, privileged=False):
    args = command.copy()
    if privileged:
        args += ["-U", admin]

    result = subprocess.run(
        args + ["-c", query],
        capture_output=True,
        text=True,
        check=True,
        timeout=5,
    )
    return result.stdout.strip()


def wait_for(query, description):
    deadline = time.monotonic() + 6

    while time.monotonic() < deadline:
        if sql(query, privileged=True) == "t":
            print("PASS:", description, flush=True)
            return

        time.sleep(0.1)

    raise RuntimeError("Timeout: " + description)


def rehash_statement(new_hash, token):
    return f"""
SELECT count(*)
FROM authn.resolve_trainer_password(
    'one@example.invalid'
) AS credential
CROSS JOIN LATERAL
authn.create_trainer_session_with_rehash(
    credential.trainer_subject_id,
    credential.password_changed_at,
    '{legacy}',
    '{new_hash}',
    decode(repeat('{token}',32),'hex')
) AS session;
"""


sql(f"""
UPDATE authn.trainer_password_credentials
SET password_hash = '{legacy}'
WHERE trainer_subject_id = '{trainer}'::uuid;
""")

processes = []

try:
    with (
        (base / "race-a.log").open("w") as log_a,
        (base / "race-b.log").open("w") as log_b,
    ):
        a = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=log_a,
            stderr=subprocess.STDOUT,
            text=True,
            env={**os.environ, "PGAPPNAME": "rehash_race_a"},
        )
        processes.append(a)

        a.stdin.write("""
SET statement_timeout = '20s';
SET idle_in_transaction_session_timeout = '20s';
BEGIN;
SET LOCAL ROLE trainercrm_app;
""")
        a.stdin.write(rehash_statement(strong_a, "55"))
        a.stdin.write("SELECT 'FIRST_READY';\n")
        a.stdin.flush()

        wait_for("""
SELECT EXISTS (
    SELECT 1 FROM pg_stat_activity
    WHERE application_name = 'rehash_race_a'
      AND state = 'idle in transaction'
      AND query LIKE '%FIRST_READY%'
);
""", "first transaction holds credential lock")

        b = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=log_b,
            stderr=subprocess.STDOUT,
            text=True,
            env={**os.environ, "PGAPPNAME": "rehash_race_b"},
        )
        processes.append(b)

        b.stdin.write("""
SET statement_timeout = '20s';
SET ROLE trainercrm_app;
""")
        b.stdin.write(rehash_statement(strong_b, "66"))
        b.stdin.close()

        wait_for("""
SELECT EXISTS (
    SELECT 1 FROM pg_stat_activity
    WHERE application_name = 'rehash_race_b'
      AND wait_event_type = 'Lock'
);
""", "second transaction is waiting for lock")

        a.stdin.write("COMMIT;\n\\q\n")
        a.stdin.flush()
        a.stdin.close()

        assert a.wait(timeout=10) == 0, "First transaction failed"
        assert b.wait(timeout=10) == 3, "Second transaction did not reject"

    output_a = (base / "race-a.log").read_text()
    output_b = (base / "race-b.log").read_text()

    assert "FIRST_READY" in output_a
    assert "1" in output_a.splitlines()
    assert "TRAINER_REHASH_CONFLICT" in output_b

    print("PASS: first transaction committed")
    print("PASS: concurrent stale rehash rejected")

    result = sql(f"""
SELECT
    (password_hash = '{strong_a}')::int,
    (password_changed_at = created_at)::int,
    (
        SELECT count(*) FROM authn.trainer_sessions
        WHERE token_sha256_digest =
            decode(repeat('55',32),'hex')
          AND trainer_subject_id = '{trainer}'::uuid
    ),
    (
        SELECT count(*) FROM authn.trainer_sessions
        WHERE token_sha256_digest =
            decode(repeat('66',32),'hex')
    )
FROM authn.trainer_password_credentials
WHERE trainer_subject_id = '{trainer}'::uuid;
""", privileged=True)

    assert result == "1|1|1|0", result

    print("PASS: winning hash preserved")
    print("PASS: password timestamp preserved")
    print("PASS: only winning session created")
    print("PASS: concurrent password rehash test")

finally:
    for process in processes:
        if process.poll() is None:
            process.terminate()

            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()

    for name in ["race-a.log", "race-b.log"]:
        path = base / name
        if path.exists():
            print(f"===== {name} =====")
            print(path.read_text())
