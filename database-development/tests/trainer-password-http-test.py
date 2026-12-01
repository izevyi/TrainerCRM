import http.client
import json
import os
import statistics
import threading
import time

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

url = urlsplit(os.environ["HTTP_TEST_BASE_URL"])

assert url.scheme == "http"
assert url.hostname == "127.0.0.1"
assert url.port is not None

one = "trainer.one@example.invalid"
two = "trainer.two@example.invalid"

password_one = os.environ["HTTP_TEST_PASSWORD_ONE"]
password_two = os.environ["HTTP_TEST_PASSWORD_TWO"]


def request(path, payload=None, ip=1, cookie=None):
    headers = {
        "X-Forwarded-For": f"192.0.2.{ip}",
        "Content-Type": "application/json",
    }

    if cookie:
        headers["Cookie"] = cookie

    conn = http.client.HTTPConnection(
        "127.0.0.1", url.port, timeout=15
    )

    start = time.perf_counter()

    try:
        conn.request(
            "POST" if payload is not None else "GET",
            path,
            body=json.dumps(payload)
                if payload is not None else None,
            headers=headers,
        )

        response = conn.getresponse()
        body = response.read()

        elapsed = (time.perf_counter() - start) * 1000

        return (
            response.status,
            elapsed,
            body,
            response.getheader("Set-Cookie"),
        )
    finally:
        conn.close()


def login(email, password, ip):
    return request(
        "/api/auth/login",
        {"email": email, "password": password},
        ip,
    )


def rejected(result, expected):
    status, elapsed, body, cookie = result

    assert status == expected, (
        f"Expected HTTP {expected}, got {status}"
    )

    assert not cookie, "Unexpected session cookie"

    expected_error = (
        "AUTH_UNAVAILABLE"
        if status == 503
        else "INVALID_CREDENTIALS"
    )

    assert json.loads(body)["error"] == expected_error

    return elapsed


print("===== HTTP WARMUP =====", flush=True)

rejected(
    login("warmup@example.invalid", "wrong-password", 1),
    401,
)

print("===== LOGIN TIMING COMPARISON =====", flush=True)

cases = {
    "absent": "absent@example.invalid",
    "legacy": one,
    "strong": two,
}

samples = {name: [] for name in cases}

for _ in range(4):
    for name, email in cases.items():
        result = login(email, "wrong-password", 2)
        samples[name].append(rejected(result, 401))

for name, values in samples.items():
    print(json.dumps({
        "scenario": name,
        "samples": len(values),
        "medianMs": round(statistics.median(values)),
        "minMs": round(min(values)),
        "maxMs": round(max(values)),
    }), flush=True)

print("===== CONCURRENT HTTP LOGIN TESTS =====", flush=True)

saturation_observed = False

for index, size in enumerate([2, 5, 10, 20]):
    barrier = threading.Barrier(size + 1)
    ip = 10 + index

    def worker(i):
        barrier.wait(timeout=10)

        result = login(
            f"load-{size}-{i}@example.invalid",
            "test-password",
            ip,
        )

        assert result[0] in (401, 503), (
            f"Unexpected load status: {result[0]}"
        )

        rejected(result, result[0])

        return result[0]

    with ThreadPoolExecutor(max_workers=size) as pool:
        futures = [
            pool.submit(worker, i)
            for i in range(size)
        ]

        barrier.wait(timeout=10)

        time.sleep(0.1)

        health = request("/api/health", ip=90)

        statuses = Counter(
            future.result() for future in futures
        )

    assert health[0] == 200, (
        "Health endpoint unavailable during load"
    )

    if statuses[503]:
        saturation_observed = True

    print(json.dumps({
        "concurrency": size,
        "responses": dict(statuses),
        "healthStatus": health[0],
        "healthMs": round(health[1]),
    }), flush=True)

assert saturation_observed, (
    "No HTTP 503 saturation response observed"
)

print("PASS: HTTP overload handling observed")

print("===== INDEPENDENT RATE LIMIT CHECK =====")

for i in range(8):
    result = login(
        "rate-limit@example.invalid",
        "wrong-password",
        30,
    )

    rejected(result, 401 if i < 5 else 429)

print("PASS: login attempt limit returns HTTP 429")

print("===== AUTHENTICATION RECOVERY =====")

for email, password in [
    (one, password_one),
    (two, password_two),
]:
    result = login(email, password, 40)

    assert result[0] == 200, (
        f"Recovery login failed: HTTP {result[0]}"
    )

    assert result[3], "Session cookie missing"

    cookie = result[3].split(";", 1)[0]

    assert cookie.startswith("trainercrm_session=")
    assert "; httponly" in result[3].lower()
    assert "; secure" in result[3].lower()
    assert "; samesite=lax" in result[3].lower()

    assert request(
        "/api/auth/me", cookie=cookie
    )[0] == 200

    assert request(
        "/api/clients", cookie=cookie
    )[0] == 200

    with ThreadPoolExecutor(max_workers=2) as pool:
        logouts = [pool.submit(request, "/api/auth/logout", {}, 40, cookie) for _ in range(2)]
        for logout in logouts:
            status, _, body, clearing_cookie = logout.result()
            assert status == 204 and not body
            assert clearing_cookie and "Max-Age=0" in clearing_cookie
    assert request("/api/auth/logout", payload={}, cookie=cookie)[0] == 204
    assert request("/api/auth/logout", payload={})[0] == 204
    assert request("/api/auth/me", cookie=cookie)[0] == 401

    print("PASS: login, session, client API and idempotent logout")

print("PASS: real HTTP authentication security tests")
