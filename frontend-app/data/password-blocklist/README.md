# TrainerCRM password blocklist

This directory contains a local password blocklist
derived from the NCSC top 100,000 password dataset
distributed through SecLists.

## Sources

- SecLists:
  https://github.com/danielmiessler/SecLists
- NCSC:
  https://www.ncsc.gov.uk/
- Have I Been Pwned / Pwned Passwords:
  https://haveibeenpwned.com/Passwords
- SecLists license:
  LICENSE-SecLists.txt

The exact source revision and checksums are recorded
in manifest.json.

## Format

- SHA-256 digests of public blocked passwords.
- UTF-8 encoding.
- Exact matching without password normalization.
- Fixed-width 32-byte binary records.
- Unique records sorted lexicographically.
- Passwords shorter than eight Unicode code points
  are omitted because registration already rejects them.

This file contains public blocklist data, not
TrainerCRM user credentials.

SHA-256 is used only for blocklist membership checks.
User passwords are stored using salted scrypt.

No external network requests are required when
checking a newly selected password.

This historical dataset is incomplete and cannot
detect every compromised password.
