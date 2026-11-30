#!/usr/bin/env bash
set -euo pipefail

tests_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
root_dir="$(CDPATH= cd -- "$tests_dir/../.." && pwd)"

cd "$root_dir/frontend-app"

for file in .env .env.local \
.env.development .env.development.local \
.env.production .env.production.local
do
    if [ -e "$file" ]; then
        echo "STOP: dotenv file present: $file" >&2
        exit 1
    fi
done

unset TRAINERCRM_DATABASE_URL DATABASE_URL
unset TRAINERCRM_SMTP_HOST TRAINERCRM_SMTP_PORT
unset TRAINERCRM_SMTP_LOGIN TRAINERCRM_SMTP_API_KEY
unset TRAINERCRM_SMTP_FROM
unset TRAINERCRM_DEMO_AUTH_HTTP_TEST
unset NODE_ENV

export NEXT_TELEMETRY_DISABLED=1
export NO_COLOR=1

test ! -e "${XDG_RUNTIME_DIR:-/tmp}/trainercrm-local-demo-$(id -u)"

echo "===== START ISOLATED REGISTRATION TEST ====="

TRAINERCRM_DEMO_REGISTRATION_HTTP_TEST=1 \
    bash "$tests_dir/local-browser-demo.sh" start

test ! -e "${XDG_RUNTIME_DIR:-/tmp}/trainercrm-local-demo-$(id -u)"

echo "PASS: temporary database cleanup verified"
