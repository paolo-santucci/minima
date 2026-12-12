#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# shellcheck disable=SC2317,SC2329 # hooks and helpers are called by the framework
#
# container/smoke-test.sh — installed as `minima-smoke-test`. The common
# checks (user, environment, git, gh, git-filter-repo, vim, ripgrep and just
# exercised, host integration, the checkout) come from
# container/common/lib/smoke.sh; this file adds Minima's. Levels, each one
# including the previous:
#
#   (default)   image: Node.js 22 and npm, stable Rust with rustfmt and
#               Clippy (a crate is built and run), the Tauri 2 Linux
#               prerequisites (a WebKitGTK program is compiled and linked),
#               Xvfb, D-Bus, the npm and crate seeds. No repository, no
#               network.
#   --project   also the checkout: dependencies and the Foliate engine are
#               installed, then npm run check, the unit tests, the production
#               build and the native library tests (cargo test --lib --locked).
#   --full      also the Playwright end-to-end tests on Chromium and WebKit,
#               i.e. everything ci.yml runs except the dependency audit.
#
# Exit status: 0 when every check passed (warnings allowed), 1 otherwise.

CC_PROJECT=minima
CC_ENV_VARS=(RUSTUP_HOME)
CC_EXTRA_TOOLS=(curl jq shellcheck python3 node npm npx cargo rustc gcc pkg-config patchelf xvfb-run dbus-run-session bash)
CC_ROOT="${CC_ROOT:-/usr/local/lib/common-container}"

cc_is_checkout() {
    [[ -n "$1" && -f "$1/package.json" && -f "$1/src-tauri/Cargo.toml" ]] \
        && grep -q '"name": "minima"' "$1/package.json"
}

# shellcheck source=lib/smoke.sh
. "$CC_ROOT/lib/smoke.sh"
# shellcheck source=stacks/node/smoke.sh
. "$CC_ROOT/stacks/node/smoke.sh"
# shellcheck source=stacks/rust/smoke.sh
. "$CC_ROOT/stacks/rust/smoke.sh"

shellcheck_works() {
    printf '#!/usr/bin/env bash\necho "ok"\n' > "$CC_WORK/s.sh" && shellcheck "$CC_WORK/s.sh"
}

webkit_compiles() {
    local -a wk_flags
    printf '#include <webkit2/webkit2.h>\nint main(void) { return webkit_get_major_version() == 2 ? 0 : 1; }\n' > "$CC_WORK/wk.c" \
        && read -r -a wk_flags <<<"$(pkg-config --cflags --libs webkit2gtk-4.1)" \
        && cc -o "$CC_WORK/wk" "$CC_WORK/wk.c" "${wk_flags[@]}" \
        && "$CC_WORK/wk"
}

pw_browsers() {
    npx playwright install --dry-run chromium webkit 2>/dev/null \
        | awk '/Install location:/ { print $3 }' \
        | while read -r dir; do [[ -d "$dir" ]] || { echo "missing: $dir"; exit 1; }; done
}

cc_smoke_image() {
    local pc
    cc_check "shellcheck lints a script" shellcheck_works
    cc_node_smoke 22
    cc_seed_smoke "npm cache" /opt/npm-cache-seed "${npm_config_cache:-$HOME/.npm}"
    cc_rust_smoke rustfmt clippy

    cc_section "Tauri 2 Linux prerequisites"
    for pc in webkit2gtk-4.1 javascriptcoregtk-4.1 libsoup-3.0 gtk+-3.0 ayatana-appindicator3-0.1 librsvg-2.0 openssl; do
        if pkg-config --exists "$pc"; then
            cc_ok "pkg-config finds $pc $(pkg-config --modversion "$pc")"
        else
            cc_bad "pkg-config $pc" "pkg-config cannot find $pc"
        fi
    done
    if [[ -e /usr/include/xdo.h ]]; then
        cc_ok "libxdo headers installed"
    else
        cc_bad "libxdo" "/usr/include/xdo.h not found (libxdo-dev)"
    fi
    cc_check "cc compiles and links a WebKitGTK 4.1 program" webkit_compiles
    # shellcheck disable=SC2016 # expanded by the inner shell, on purpose
    cc_check "Xvfb starts a display (xvfb-run)" xvfb-run -a sh -c 'test -n "$DISPLAY"'
    # shellcheck disable=SC2016 # expanded by the inner shell, on purpose
    cc_check "a private session D-Bus starts (dbus-run-session)" dbus-run-session -- sh -c 'test -n "$DBUS_SESSION_BUS_ADDRESS"'
}

# --project and --full, run inside the checkout.
cc_smoke_project() {
    cc_section "Minima checkout"
    if [[ -d node_modules/.bin ]]; then
        cc_ok "node_modules installed"
    else
        cc_bad "node_modules" "node_modules is missing: run 'minima-bootstrap' after setting MINIMA_FOLIATE_SOURCE"
    fi
    if [[ -f vendor/foliate-js/.minima-revision ]]; then
        cc_ok "Foliate engine prepared (vendor/foliate-js at $(cut -c1-12 vendor/foliate-js/.minima-revision))"
    else
        cc_bad "Foliate" "vendor/foliate-js is missing: run 'minima-bootstrap' with MINIMA_FOLIATE_SOURCE (scripts/prepare-foliate.mjs prepares it)"
    fi

    cc_section "Checks, unit tests and builds"
    cc_check "npm run check (svelte-check)" npm run check
    cc_check "npm test (vitest)" npm test
    cc_check "npm run build (vite)" npm run build
    cc_check "cargo test --lib --locked (src-tauri)" cargo test --manifest-path src-tauri/Cargo.toml --lib --locked

    if cc_level_at_least full; then
        cc_section "End-to-end tests (Playwright)"
        cc_check "Playwright browsers for this @playwright/test are installed" pw_browsers
        cc_check "npx playwright test (Chromium, WebKit)" npx playwright test
    fi
}

cc_smoke_main "$@"
