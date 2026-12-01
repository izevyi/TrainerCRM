import base64
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
from urllib.parse import urlsplit


base = urlsplit(os.environ["HTTP_TEST_BASE_URL"])
assert base.scheme == "http" and base.hostname == "127.0.0.1" and base.port
mailbox = Path(os.environ["RESET_TEST_MAILBOX"])
trainer_one = "trainer.one@example.invalid"
trainer_two = "trainer.two@example.invalid"
password_one = os.environ["HTTP_TEST_PASSWORD_ONE"]
password_two = os.environ["HTTP_TEST_PASSWORD_TWO"]


def request(path, data=None, cookie=None, ip=50, origin=None):
    headers = {"Content-Type": "application/json", "X-Forwarded-For": f"192.0.2.{ip}"}
    if cookie:
        headers["Cookie"] = cookie
    if origin:
        headers["Origin"] = origin
    connection = http.client.HTTPConnection(base.hostname, base.port, timeout=15)
    try:
        connection.request(
            "POST" if data is not None else "GET",
            path,
            body=json.dumps(data) if data is not None else None,
            headers=headers,
        )
        response = connection.getresponse()
        return response.status, response.read(), response.getheader("Set-Cookie")
    finally:
        connection.close()


def expect_login(email, password, ip):
    status, _, cookie = login(email, password, ip)
    assert status == 200 and cookie
    return cookie.split(";", 1)[0]


def login(email, password, ip):
    return request("/api/auth/login", {"email": email, "password": password}, ip=ip)


def start(email, ip, origin=None):
    return request("/api/auth/request-password-reset", {"email": email}, ip=ip, origin=origin)


def complete(token, password):
    return request("/api/auth/reset-password", {"token": token, "password": password})


def smtp_attempt(index):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        if mailbox.is_file():
            lines = mailbox.read_text().splitlines(keepends=True)
            if len(lines) > index and lines[index].endswith("\n"):
                return json.loads(lines[index])
        time.sleep(0.1)
    raise AssertionError(f"SMTP attempt {index + 1} was not observed")


def delivered_message(index, recipient, subject):
    event = smtp_attempt(index)
    assert event["code"] == 250
    headers, encoded = event["message"].removesuffix("\r\n.\r\n").split("\r\n\r\n", 1)
    assert f"To: <{recipient}>" in headers.splitlines()
    assert f"Subject: {subject}" in headers.splitlines()
    return base64.b64decode(encoded).decode()


def reset_link(index, recipient):
    body = delivered_message(index, recipient, "Reset your TrainerCRM password")
    match = re.search(r"https://trainer-crm\.ru/reset-password#token=([A-Za-z0-9_-]{43})", body)
    assert match
    return match.group(1)


def advance_cooldown(recipient, delivered):
    # Advance only this synthetic trainer's cooldown in the disposable database.
    # For an accepted message, wait for the application's delivery callback.
    predicate = "reset.token_digest IS NOT NULL" if delivered else "reset.pending_digest IS NOT NULL"
    sql = f"""
        UPDATE authn.trainer_password_resets AS reset
           SET last_requested_at = clock_timestamp() - interval '3 minutes'
          FROM authn.email_identities AS identity
         WHERE identity.id = reset.email_identity_id
           AND identity.canonical_email = :'recipient'
           AND {predicate}
        RETURNING 1;
    """
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        result = subprocess.run(
            ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-v", f"recipient={recipient}"],
            input=sql, text=True, capture_output=True, check=True, timeout=3,
        )
        if result.stdout.strip() == "1":
            return
        time.sleep(0.1)
    raise AssertionError("Reset request was not recorded in the expected delivery state")


status, html, _ = request("/reset-password")
assert status == 200 and b'content="no-referrer"' in html
cookie_one = expect_login(trainer_one, password_one, 51)
cookie_two = expect_login(trainer_two, password_two, 52)
assert start(trainer_one, 53, "https://other.invalid")[0] == 400
expected = (202, b'{"status":"CHECK_EMAIL"}', None)
assert start("absent@example.invalid", 53) == expected

assert start(trainer_one, 53) == expected
original_link = reset_link(0, trainer_one)
advance_cooldown(trainer_one, delivered=True)
mailbox.with_suffix(mailbox.suffix + ".reject-next").touch()
assert start(trainer_one, 54) == expected
assert smtp_attempt(1) == {"code": 451, "message": None}

new_password = secrets.token_urlsafe(27)
assert complete(original_link, "short")[0] == 400
status, body, _ = complete(original_link, "123456789012345")
assert status == 400 and json.loads(body)["error"] == "PASSWORD_WEAK"
assert complete(secrets.token_urlsafe(32), new_password)[0] == 400
with ThreadPoolExecutor(max_workers=2) as pool:
    statuses = list(pool.map(lambda _: complete(original_link, new_password)[0], range(2)))
assert sorted(statuses) == [204, 400], statuses
assert complete(original_link, new_password)[0] == 400
assert request("/api/auth/me", cookie=cookie_one)[0] == 401
assert request("/api/auth/me", cookie=cookie_two)[0] == 200
assert login(trainer_one, password_one, 55)[0] == 401
expect_login(trainer_one, new_password, 55)
notification = delivered_message(2, trainer_one, "Your TrainerCRM password was changed")
assert original_link not in notification and new_password not in notification

mailbox.with_suffix(mailbox.suffix + ".reject-next").touch()
assert start(trainer_two, 56) == expected
assert smtp_attempt(3) == {"code": 451, "message": None}
advance_cooldown(trainer_two, delivered=False)
assert start(trainer_two, 56) == expected
retry_link = reset_link(4, trainer_two)
assert complete(retry_link, secrets.token_urlsafe(27))[0] == 204
delivered_message(5, trainer_two, "Your TrainerCRM password was changed")
assert len(mailbox.read_text().splitlines()) == 6
print("PASS: real HTTP reset, rejected SMTP, successful retry, one-use links and isolated session revocation")
