#!/usr/bin/env bash
set -euo pipefail
cd "${1:-$PWD}"
if [[ ! -f package.json || ! -f src-tauri/Cargo.toml ]]; then
    echo "Run from the Minima repository root." >&2
    exit 1
fi
if [[ -f package-lock.json ]]; then
    npm ci
else
    npm install
fi
npx playwright install --with-deps chromium webkit
