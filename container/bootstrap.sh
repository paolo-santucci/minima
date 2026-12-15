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
#   - Android: the SDK packages scripts/native/android.sh pins (platform,
#     build-tools, NDK) into ~/Android/Sdk, after the licences are accepted
#     (container/common/stacks/android-sdk), and, with /dev/kvm, the headless
#     emulator with its system image and AVD (stacks/android-emulator)
#   - the checkout: npm ci (which installs package-lock.json and prepares the
#     Foliate engine in vendor/ from an explicit, verified archive), the
#     Playwright browsers for the @playwright/test version it installed, and
#     the src-tauri crates with --locked
#
# The Foliate engine is never fetched: image and bootstrap only accept an
# explicit MINIMA_FOLIATE_SOURCE archive that scripts/prepare-foliate.mjs
# verifies against its pinned revision and SHA-256. CI downloads the pinned
# archive itself (.github/workflows/container.yml) and mounts it read-only.
# Without the variable the checkout step fails closed with
# MISSING_FOLIATE_SOURCE instead of reusing an old vendor/foliate-js.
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

# The Android SDK packages scripts/native/android.sh checks for: keep the two
# in step. The emulator is for agents and scripts (android-headless); its
# API level only has to be an x86_64 image the lane accepts.
CC_ANDROID_PACKAGES=(
    "platform-tools"
    "platforms;android-37.0"
    "build-tools;36.0.0"
    "ndk;29.0.13846066"
)
CC_ANDROID_EMULATOR_API=36
CC_ANDROID_EMULATOR_AVD=minima-api36

# shellcheck source=lib/bootstrap.sh
. "$CC_ROOT/lib/bootstrap.sh"
# shellcheck source=stacks/android-sdk/bootstrap.sh
. "$CC_ROOT/stacks/android-sdk/bootstrap.sh"
# shellcheck source=stacks/android-emulator/bootstrap.sh
. "$CC_ROOT/stacks/android-emulator/bootstrap.sh"

minima_caches_step() {
    cc_step "Caches"
    cc_seed_step "npm cache" /opt/npm-cache-seed "${npm_config_cache:-$HOME/.npm}"
    cc_seed_step "crate cache" /opt/cargo-seed "${CARGO_HOME:-$HOME/.cargo}"
}

# The verified Foliate archive is the only accepted engine source. The digest
# check happens in scripts/prepare-foliate.mjs (npm ci runs it as postinstall);
# this guard only ensures a regular, non-symlink archive was supplied and is
# readable, so a missing or wrong value fails before any dependency install.
# The messages stay generic: the source path is never written to the log.
minima_require_foliate_source() {
    if [[ -z "${MINIMA_FOLIATE_SOURCE:-}" ]]; then
        cc_error "MISSING_FOLIATE_SOURCE: the verified Foliate archive is required (pinned revision and SHA-256 in docs/evidence/reports/foliate-source.md)"
        return 1
    fi
    if [[ -L "$MINIMA_FOLIATE_SOURCE" || ! -f "$MINIMA_FOLIATE_SOURCE" ]]; then
        cc_error "MISSING_FOLIATE_SOURCE: the supplied Foliate source is invalid: expected a regular archive file, not a symlink or special file"
        return 1
    fi
    if [[ ! -r "$MINIMA_FOLIATE_SOURCE" ]]; then
        cc_error "MISSING_FOLIATE_SOURCE: the supplied Foliate source is unreadable"
        return 1
    fi
    cc_info "Foliate source: archive supplied"
    # npm ci runs the postinstall in a child process: it must inherit the
    # archive path, not just see it in this shell.
    export MINIMA_FOLIATE_SOURCE
}

# The checkout: locked dependencies, Foliate from that source, Playwright
# browsers, locked crates.
minima_checkout_step() {
    local out
    cc_step "Checkout set-up"
    if [[ -z "$CC_REPO_DIR" ]]; then
        cc_info "skipped (no checkout)"
        return 0
    fi
    minima_require_foliate_source || return 0
    # npm ci installs exactly package-lock.json; its postinstall prepares
    # vendor/foliate-js from MINIMA_FOLIATE_SOURCE. --prefer-offline uses the
    # seeded cache first without letting it change the resolved tree.
    if out=$(cd "$CC_REPO_DIR" && npm ci --prefer-offline --no-audit --no-fund 2>&1); then
        cc_info "npm ci: locked dependencies installed, Foliate engine prepared in vendor/"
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
        cc_error "npm ci failed:"
        cc_show_tail "$out"
    fi
    if (cd "$CC_REPO_DIR" && cargo fetch --manifest-path src-tauri/Cargo.toml --locked --quiet); then
        cc_info "src-tauri crates fetched from Cargo.lock (--locked): native builds work offline"
    else
        cc_error "cargo fetch --locked failed (network, or Cargo.lock out of date)"
    fi
}

cc_project_steps() {
    minima_caches_step
    cc_android_sdk_step || true
    cc_android_emulator_step
    minima_checkout_step
}

cc_bootstrap_main "$@"
