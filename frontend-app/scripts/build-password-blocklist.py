#!/usr/bin/env python3

import hashlib
import json
import sys

from pathlib import Path

REVISION = "6becb9c84a7e32f1f1a98f81bda11d8f34725d03"

SOURCE_SHA256 = (
    "c2e5696882c603b76bb67a47ee970897"
    "e5a76fc4c3f5547abe3d0ca340c576e0"
)

SOURCE_PATH = (
    "Passwords/Common-Credentials/"
    "100k-most-used-passwords-NCSC.txt"
)

source_file = Path(sys.argv[1])
license_file = Path(sys.argv[2])
output = Path(sys.argv[3])

raw = source_file.read_bytes()

source_digest = hashlib.sha256(raw).hexdigest()

assert source_digest == SOURCE_SHA256, (
    "Unexpected source checksum"
)

lines = raw.decode("utf-8-sig").splitlines()

eligible = {
    password
    for password in lines
    if 8 <= len(password)
    and len(password.encode("utf-8")) <= 1024
}

assert len(lines) == 99840
assert len(eligible) == 47324

digests = sorted({
    hashlib.sha256(
        password.encode("utf-8")
    ).digest()
    for password in eligible
})

assert len(digests) == len(eligible)

binary = b"".join(digests)

assert len(binary) == 1514368

manifest = {
    "formatVersion": 1,
    "algorithm": "SHA-256",
    "recordBytes": 32,
    "encoding": "UTF-8",
    "matching": "exact",
    "sorted": True,
    "minimumCodePoints": 8,
    "maximumUtf8Bytes": 1024,
    "entryCount": len(digests),
    "binaryBytes": len(binary),
    "binarySha256": hashlib.sha256(
        binary
    ).hexdigest(),
    "source": {
        "repository": (
            "https://github.com/"
            "danielmiessler/SecLists"
        ),
        "revision": REVISION,
        "path": SOURCE_PATH,
        "sha256": SOURCE_SHA256,
        "originalPublisher": "NCSC",
        "originalDataset": "Pwned Passwords",
    },
}

license_text = license_file.read_text(
    encoding="utf-8"
)

assert "MIT License" in license_text
assert "Daniel Miessler" in license_text

output.mkdir(parents=True, exist_ok=True)

(output / "ncsc-sha256.bin").write_bytes(
    binary
)

(output / "manifest.json").write_text(
    json.dumps(
        manifest,
        indent=2,
        ensure_ascii=False,
    ) + "\n",
    encoding="utf-8",
)

(output / "LICENSE-SecLists.txt").write_text(
    license_text,
    encoding="utf-8",
)

print(json.dumps(manifest, indent=2))
print("DICTIONARY_BUILD_OK")
