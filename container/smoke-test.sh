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
#               Xvfb, D-Bus, the npm and crate seeds; for Android JDK 17,
#               the Rust Android targets, the SDK, NDK and headless emulator
#               the bootstrap installs (warnings until it ran); for Flatpak
#               flatpak, flatpak-builder, a working bubblewrap sandbox and
#               the runtimes (warnings: they depend on how the container was
#               created and on --with-flatpak). No repository, no network.
#   --project   also the checkout: dependencies and the Foliate engine are
#               installed, then npm run check, the unit tests, the production
#               build and the native library tests (cargo test --lib --locked),
#               and the preflight of the Android and Flatpak native lanes
#               (scripts/native/<target>.sh preflight).
#   --full      also the Playwright end-to-end tests on Chromium and WebKit,
#               i.e. everything ci.yml runs except the dependency audit.
#   --emulator  (with any level) also boots the headless Android emulator,
#               takes a screenshot and stops it: a few minutes, needs
#               /dev/kvm.
#
# Exit status: 0 when every check passed (warnings allowed), 1 otherwise.

CC_PROJECT=minima
CC_ENV_VARS=(RUSTUP_HOME JAVA_HOME)
CC_EXTRA_TOOLS=(curl jq shellcheck python3 node npm npx cargo rustc gcc pkg-config patchelf xvfb-run dbus-run-session bash java javac flatpak flatpak-builder bwrap eu-strip minima-dbus minima-flatpak-builder)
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
# shellcheck source=stacks/android-sdk/smoke.sh
. "$CC_ROOT/stacks/android-sdk/smoke.sh"
# shellcheck source=stacks/android-emulator/smoke.sh
. "$CC_ROOT/stacks/android-emulator/smoke.sh"

# The same settings as container/bootstrap.sh.
CC_ANDROID_PACKAGES=(
    "platform-tools"
    "platforms;android-37.0"
    "build-tools;36.0.0"
    "ndk;29.0.13846066"
)
CC_ANDROID_EMULATOR_API=36
CC_ANDROID_EMULATOR_AVD=minima-api36
ANDROID_RUST_TARGETS=(aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android)
MINIMA_FLATPAK_REFS=(
    runtime/org.gnome.Platform/x86_64/51
    runtime/org.gnome.Sdk/x86_64/51
    runtime/org.freedesktop.Sdk.Extension.rust-stable/x86_64/26.08
    runtime/org.freedesktop.Sdk.Extension.node22/x86_64/26.08
)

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

jdk_compiles() {
    printf 'public class Hello { public static void main(String[] a) { System.out.println("ok"); } }\n' > "$CC_WORK/Hello.java" \
        && "$JAVA_HOME/bin/javac" -d "$CC_WORK" "$CC_WORK/Hello.java" \
        && [[ "$("$JAVA_HOME/bin/java" -cp "$CC_WORK" Hello)" == ok ]]
}

java_major() {
    "$1/bin/java" -XshowSettings:properties -version 2>&1 \
        | awk -F' = ' '/java.specification.version/ { print $2 }'
}

# bubblewrap creates the sandbox flatpak-builder builds in; the default
# seccomp profile and masked /proc of Docker and Podman prevent it.
bwrap_works() {
    bwrap --unshare-all --dev-bind / / --proc /proc true
}

flatpak_runtimes_installed() {
    local ref
    for ref in "${MINIMA_FLATPAK_REFS[@]}"; do
        flatpak --user info "$ref" >/dev/null 2>&1 || return 1
    done
}

# native_preflight TARGET: scripts/native/TARGET.sh preflight, into a fresh
# directory, for this checkout's HEAD. Exit status 0 passed, 2 a missing
# prerequisite (listed in its provenance.json), 1 an execution failure.
native_preflight() {
    local out="$CC_WORK/native-$1"
    MINIMA_NATIVE_COMMIT=$(git rev-parse HEAD) || return 1
    # The caches the Flatpak lane stages into its offline build, as
    # .github/workflows/native-smoke.yml passes them.
    MINIMA_NPM_CACHE="${npm_config_cache:-$HOME/.npm}"
    MINIMA_CARGO_CACHE="${CARGO_HOME:-$HOME/.cargo}"
    export MINIMA_NATIVE_COMMIT MINIMA_NPM_CACHE MINIMA_CARGO_CACHE
    minima-dbus bash "scripts/native/$1.sh" preflight "$out" || {
        local rc=$?
        [[ -f "$out/provenance.json" ]] \
            && jq -r '.result.blocker.missingTools // [] | "missing: " + join(", ")' "$out/provenance.json"
        return "$rc"
    }
}

pw_browsers() {
    npx playwright install --dry-run chromium webkit 2>/dev/null \
        | awk '/Install location:/ { print $3 }' \
        | while read -r dir; do [[ -d "$dir" ]] || { echo "missing: $dir"; exit 1; }; done
}

cc_smoke_image() {
    local pc target rust_args=(rustfmt clippy)
    cc_check "shellcheck lints a script" shellcheck_works
    cc_node_smoke 22
    cc_seed_smoke "npm cache" /opt/npm-cache-seed "${npm_config_cache:-$HOME/.npm}"
    for target in "${ANDROID_RUST_TARGETS[@]}"; do rust_args+=(--target "$target"); done
    cc_rust_smoke "${rust_args[@]}"

    cc_section "Java (Android builds)"
    if [[ -n "${JAVA_HOME:-}" && -x "${JAVA_HOME}/bin/javac" && "$(java_major "$JAVA_HOME")" == "17" ]]; then
        cc_ok "JAVA_HOME is a JDK 17 ($JAVA_HOME)"
        cc_check "JDK 17 compiles and runs a class" jdk_compiles
    else
        cc_bad "JAVA_HOME" "JAVA_HOME '${JAVA_HOME:-<unset>}' is not a JDK 17"
    fi
    cc_android_sdk_smoke
    if [[ -d "${NDK_HOME:-}" ]]; then
        cc_ok "NDK_HOME is the NDK ($NDK_HOME)"
    else
        cc_missing "NDK_HOME" "NDK_HOME '${NDK_HOME:-<unset>}' does not exist yet: run 'minima-bootstrap'"
    fi
    cc_android_emulator_smoke

    cc_section "Flatpak"
    cc_check "flatpak runs" flatpak --version
    cc_check "flatpak-builder runs" flatpak-builder --version
    if bwrap_works >/dev/null 2>&1; then
        cc_ok "bubblewrap can create its sandbox (flatpak-builder works here)"
    else
        cc_warn "bubblewrap cannot create its sandbox: flatpak-builder needs the container options in CONTAINER.md (\"Android and Flatpak\")"
    fi
    if flatpak_runtimes_installed; then
        cc_ok "Flatpak runtimes installed: GNOME 51 Platform and SDK, rust-stable and node22 26.08"
        if bwrap_works >/dev/null 2>&1; then
            cc_check "flatpak run works in the GNOME 51 SDK (minima-dbus; WebKitGTK 4.1 found)" \
                minima-dbus flatpak run --command=pkg-config org.gnome.Sdk//51 --modversion webkit2gtk-4.1
        fi
    else
        cc_warn "the Flatpak runtimes are not installed: run 'minima-bootstrap --with-flatpak' to build the Flatpak"
    fi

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

    cc_section "Native lanes (preflight)"
    if [[ -z "${MINIMA_FOLIATE_SOURCE:-}" ]]; then
        cc_warn "MINIMA_FOLIATE_SOURCE is not set: the native lane preflights need the Foliate archive, skipped"
    else
        cc_check "Android lane: scripts/native/android.sh preflight" native_preflight android
        if flatpak_runtimes_installed; then
            cc_check "Flatpak lane: scripts/native/flatpak.sh preflight" native_preflight flatpak
        else
            cc_warn "Flatpak lane preflight skipped: no runtimes (minima-bootstrap --with-flatpak)"
        fi
    fi

    if cc_level_at_least full; then
        cc_section "End-to-end tests (Playwright)"
        cc_check "Playwright browsers for this @playwright/test are installed" pw_browsers
        cc_check "npx playwright test (Chromium, WebKit)" npx playwright test
    fi
}

cc_smoke_main "$@"
