#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# shellcheck disable=SC2317,SC2329 # hooks are called by the framework
#
# container/bootstrap.sh — installed as `minima-bootstrap`. Sets up what the
# image cannot carry (container/common/RULES.md, section 6). The common steps
# (git identity, GitHub CLI, checkout or --clone, safe.directory, smoke test,
# summary) come from container/common/lib/bootstrap.sh; this file adds
# Minima's:
#
#   - caches: the npm and crate caches, copied from the image's seeds into
#     ~/.npm and ~/.cargo
#   - the checkout: npm install (which prepares the Foliate engine in
#     vendor/), the Playwright browsers for the @playwright/test version it
#     installed, the src-tauri crates
#
# No signing material or credential is set up here or stored in the image.
#
# Idempotent: every step checks before it changes anything. It never needs
# root.

CC_PROJECT=minima
CC_REPO_URL="${MINIMA_REPO_URL:-https://github.com/paolo-santucci/minima.git}"
CC_REPO_BRANCH=""
CC_ROOT="${CC_ROOT:-/usr/local/lib/common-container}"

cc_is_checkout() {
    [[ -n "$1" && -f "$1/package.json" && -f "$1/src-tauri/Cargo.toml" ]] \
        && grep -q '"name": "minima"' "$1/package.json"
}

# shellcheck source=lib/bootstrap.sh
. "$CC_ROOT/lib/bootstrap.sh"

minima_caches_step() {
    cc_step "Caches"
    cc_seed_step "npm cache" /opt/npm-cache-seed "${npm_config_cache:-$HOME/.npm}"
    cc_seed_step "crate cache" /opt/cargo-seed "${CARGO_HOME:-$HOME/.cargo}"
}

# The checkout: dependencies, Foliate, Playwright browsers, crates.
minima_checkout_step() {
    local out
    cc_step "Checkout set-up"
    if [[ -z "$CC_REPO_DIR" ]]; then
        cc_info "skipped (no checkout)"
        return 0
    fi
    # --prefer-offline uses the seeded cache first; no lockfile is committed,
    # so npm still resolves the ranges in package.json.
    if out=$(cd "$CC_REPO_DIR" && npm install --prefer-offline --no-audit --no-fund 2>&1); then
        cc_info "npm install: dependencies installed, Foliate engine prepared in vendor/"
        # The browser builds belong to the @playwright/test version just
        # installed, so they are installed per checkout, into
        # ~/.cache/ms-playwright (persistent with the home).
        if out=$(cd "$CC_REPO_DIR" && npx playwright install chromium webkit 2>&1); then
            cc_info "Playwright browsers (Chromium, WebKit) installed for $(cd "$CC_REPO_DIR" && npx playwright --version 2>/dev/null)"
        else
            cc_error "npx playwright install failed:"
            cc_show_tail "$out" 10
        fi
    else
        cc_error "npm install failed:"
        cc_show_tail "$out"
    fi
    if (cd "$CC_REPO_DIR" && cargo fetch --manifest-path src-tauri/Cargo.toml --quiet); then
        cc_info "src-tauri crates fetched: native builds work offline"
    else
        cc_error "cargo fetch failed (network?)"
    fi
}

cc_project_steps() {
    minima_caches_step
    minima_checkout_step
}

cc_bootstrap_main "$@"
