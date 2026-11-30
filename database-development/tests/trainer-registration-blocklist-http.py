import http.client
import json
import re
import sys

from pathlib import Path
from urllib.parse import urlsplit

url = urlsplit(sys.argv[1])
legal_file = Path(sys.argv[2])
phase = sys.argv[3]

assert url.scheme == "http"
assert url.hostname == "127.0.0.1"
assert url.port is not None

text = legal_file.read_text(encoding="utf-8")

match = re.search(
    r"export const LEGAL_VERSIONS = (\{.*?\}) as const;",
    text,
    re.S,
)

assert match is not None

legal = json.loads(match.group(1))

legal.update({
    "agreementAccepted": True,
    "consentAccepted": True,
})


def register(email, password, status, error):
    payload = {
        "email": email,
        "password": password,
        "legal": legal,
    }

    conn = http.client.HTTPConnection(
        "127.0.0.1", url.port, timeout=90
    )

    try:
        conn.request(
            "POST",
            "/api/auth/register",
            body=json.dumps(payload),
            headers={
                "Content-Type": "application/json",
                "Origin": f"http://127.0.0.1:{url.port}",
            },
        )

        response = conn.getresponse()
        body = json.loads(response.read())

        assert response.status == status, (
            f"Expected HTTP {status}, got {response.status}"
        )

        assert body == {"error": error}
        assert response.getheader("Set-Cookie") is None
        assert response.getheader("Cache-Control") == "no-store"

        if status == 429:
            assert response.getheader("Retry-After") == "60"

        print(f"PASS: HTTP {status} {error}", flush=True)

    finally:
        conn.close()


if phase == "weak":
    register(
        "short-test@example.invalid",
        "violet-river-7",
        400,
        "INVALID_REGISTRATION",
    )

    print("PASS: fourteen-character password rejected")

    for password in [
        "123456789012345",
        "я" * 15,
        "a" * 15,
    ]:
        register(
            "weak-test@example.invalid",
            password,
            400,
            "PASSWORD_WEAK",
        )

    register(
        "weak-test@example.invalid",
        "123456789012345",
        429,
        "RATE_LIMITED",
    )

    print("PASS: weak passwords and durable rate limit")

elif phase == "allowed":
    # SMTP is intentionally unconfigured.
    # Registration must reach PostgreSQL, but mail
    # delivery must fail before any network connection.
    register(
        "allowed-test@example.invalid",
        "winter-lantern-copper-7391",
        503,
        "REGISTRATION_UNAVAILABLE",
    )

    print("PASS: unlisted password reached registration flow")

else:
    raise RuntimeError("Unknown test phase")
