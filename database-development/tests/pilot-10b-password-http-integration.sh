#!/usr/bin/env bash
set -euo pipefail

tests_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
root_dir="$(CDPATH= cd -- "$tests_dir/../.." && pwd)"

cd "$root_dir/frontend-app"

for file in .env .env.local .env.production .env.production.local; do
    if [ -e "$file" ]; then
        echo "STOP: dotenv file present: $file" >&2
        exit 1
    fi
done

unset TRAINERCRM_DATABASE_URL DATABASE_URL
unset TRAINERCRM_STRONG_PASSWORD_HASHES NODE_ENV

export NEXT_TELEMETRY_DISABLED=1
export NO_COLOR=1

echo "===== LOCAL PRODUCTION BUILD ====="

npm run build

echo "===== START ISOLATED HTTP TEST ====="

TRAINERCRM_DEMO_AUTH_HTTP_TEST=1 \
    bash "$tests_dir/local-browser-demo.sh" start

test ! -e "${XDG_RUNTIME_DIR:-/tmp}/trainercrm-local-demo-$(id -u)"

echo "PASS: temporary demo cleanup verified"
echo "PASS: local HTTP security integration completed"
