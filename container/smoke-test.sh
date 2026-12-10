#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0

# The *_works helpers below are called indirectly through check(); shellcheck
# cannot see that and reports them as unreachable (SC2317) or never invoked
# (SC2329, newer releases).
# shellcheck disable=SC2317,SC2329
#
# container/smoke-test.sh — health checks for the Minima development
# container. Installed in the image as `minima-smoke-test`.
#
# Levels, each one including the previous:
#
#   (default)   image: user, locale, required tools (exercised, not just found
#               on PATH), Node.js 22 and npm, stable Rust with rustfmt and
#               Clippy (a crate is built and run), the Tauri 2 Linux
#               prerequisites (a WebKitGTK program is compiled and linked),
#               Xvfb, D-Bus, the npm and crate seeds, and what the host passed
#               in (display, GPU render node, session bus). No repository, no
#               network.
#   --project   also the checkout in the current directory (or --repo DIR):
#               git can read it, dependencies and the Foliate engine are
#               installed, then npm run check, the unit tests, the production
#               build and the native library tests (cargo test --lib).
#   --full      also the Playwright end-to-end tests on Chromium and WebKit,
#               i.e. everything ci.yml runs except the dependency audit.
#
# Exit status: 0 when every check passed (warnings allowed), 1 otherwise.
# Every failing check prints what is wrong; the run does not stop at the first
# failure, so one invocation reports everything that needs fixing.

set -uo pipefail

LEVEL="image"
REPO_DIR=""

usage() {
    cat <<'USAGE'
Usage: minima-smoke-test [--project | --full] [--repo DIR]

  (no flag)    check the image and what the host passed in (display, GPU, bus)
  --project    also check the repository: check, unit tests, build, cargo tests
  --full       also run the Playwright end-to-end tests (Chromium and WebKit)
  --repo DIR   repository to check (default: the git top level of the current
               directory)
  -h, --help   show this help
USAGE
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --project)  LEVEL="project" ;;
        --full)     LEVEL="full" ;;
        --repo)     [[ $# -ge 2 ]] || { echo "--repo needs a directory" >&2; exit 2; }
                    REPO_DIR="$2"; shift ;;
        --repo=*)   REPO_DIR="${1#*=}" ;;
        -h|--help)  usage; exit 0 ;;
        *)          echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
    shift
done

# ---------------------------------------------------------------------------
# Environment defaults. The image sets most of these with ENV, but `su -`, SSH
# and some terminal integrations can drop them. Record which ones the calling
# shell lacked (reported below), then load the image's defaults so the rest
# of the checks test the installation rather than the entry point.
# ---------------------------------------------------------------------------
MISSING_ENV=()
[[ -n "${RUSTUP_HOME:-}" ]] || MISSING_ENV+=("RUSTUP_HOME")
PROFILE=/etc/profile.d/10-minima.sh
[[ -r "$PROFILE" ]] || PROFILE="$(dirname "$(readlink -f "$0")")/profile.sh"
# shellcheck source-path=SCRIPTDIR source=profile.sh
[[ -r "$PROFILE" ]] && . "$PROFILE"

# ---------------------------------------------------------------------------
# Reporting
# ---------------------------------------------------------------------------
PASS=0
FAIL=0
WARN=0
FAILED_CHECKS=()

if [[ -t 1 ]]; then
    C_OK=$'\e[32m'; C_FAIL=$'\e[31m'; C_WARN=$'\e[33m'; C_HEAD=$'\e[1m'; C_OFF=$'\e[0m'
else
    C_OK=""; C_FAIL=""; C_WARN=""; C_HEAD=""; C_OFF=""
fi

section() { printf '\n%s== %s ==%s\n' "$C_HEAD" "$*" "$C_OFF"; }
ok()      { PASS=$((PASS + 1)); printf '  %sPASS%s  %s\n' "$C_OK" "$C_OFF" "$*"; }
warn()    { WARN=$((WARN + 1)); printf '  %sWARN%s  %s\n' "$C_WARN" "$C_OFF" "$*"; }
# bad <check name> [explanation]: the explanation, when given, is what is printed.
bad()     { FAIL=$((FAIL + 1)); FAILED_CHECKS+=("[$1]"); printf '  %sFAIL%s  %s\n' "$C_FAIL" "$C_OFF" "${2:-$1}"; }

# check <description> <command...>: PASS when the command exits 0. On failure
# the last lines of its output are shown so the cause is visible.
check() {
    local desc="$1"; shift
    local out
    if out=$("$@" 2>&1); then
        ok "$desc"
    else
        bad "$desc"
        printf '%s\n' "$out" | tail -n 15 | sed 's/^/        | /'
    fi
}

# tool_version <tool>: the first output line that carries a version number.
tool_version() {
    local flag="--version"
    case "$1" in dbus-run-session|xvfb-run) echo "(present)"; return ;; esac
    local out line
    out=$("$1" "$flag" 2>&1)
    # Capture first: grep -m 1 on a pipe could SIGPIPE the tool under pipefail.
    line=$(grep -m 1 -E '[0-9]+\.[0-9]+|[0-9a-f]{12}' <<<"$out")
    echo "${line:-(no version output)}"
}

WORK=$(mktemp -d "${TMPDIR:-/tmp}/minima-smoke.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------------------
# 1. User and shell environment
# ---------------------------------------------------------------------------
section "User and environment"

if [[ "$(id -u)" -ne 0 ]]; then
    ok "running as non-root user '$(id -un)' (uid $(id -u))"
else
    bad "non-root user" "running as root: start the container as the development user (uid 1000)"
fi

if [[ -n "${HOME:-}" && -d "$HOME" && -w "$HOME" ]]; then
    ok "HOME ($HOME) exists and is writable"
else
    bad "writable HOME" "HOME '${HOME:-<unset>}' is missing or not writable"
fi

if [[ ${#MISSING_ENV[@]} -eq 0 ]]; then
    ok "image environment variables present in this shell"
elif [[ -r /etc/profile.d/10-minima.sh ]]; then
    warn "this shell lacked ${MISSING_ENV[*]} (entered without the image's ENV: su -, SSH, a terminal integration?). Defaults loaded for this run; open a login shell (bash -l) to get them in your shell"
else
    bad "image environment" "this shell lacks ${MISSING_ENV[*]} and the image has no /etc/profile.d/10-minima.sh: pull a newer image"
fi

charmap=$(locale charmap 2>/dev/null || true)
if [[ "$charmap" == "UTF-8" ]]; then
    ok "locale charmap is UTF-8 (LANG=${LANG:-unset})"
else
    bad "UTF-8 locale" "locale charmap is '$charmap', expected UTF-8"
fi

# ---------------------------------------------------------------------------
# 2. Command-line tools: each one is exercised, not only located.
# ---------------------------------------------------------------------------
section "Command-line tools"

for tool in git gh git-filter-repo vim rg curl jq shellcheck python3 node npm npx cargo rustc gcc pkg-config patchelf xvfb-run dbus-run-session bash; do
    if command -v "$tool" >/dev/null 2>&1; then
        ok "$tool on PATH: $(tool_version "$tool")"
    elif [[ "$tool" == git-filter-repo ]] && git filter-repo --version >/dev/null 2>&1; then
        # Fedora installs it in git's exec path, not on PATH.
        ok "git-filter-repo in git's exec path: $(git filter-repo --version 2>&1)"
    else
        bad "$tool installed" "$tool not found on PATH"
    fi
done

# git: create a repository and a commit.
git_works() {
    local r="$WORK/git-basic"
    git init -q -b main "$r" \
        && printf 'hello\n' > "$r/a.txt" \
        && git -C "$r" add a.txt \
        && git -C "$r" -c user.name=smoke -c user.email=smoke@example.invalid commit -q -m init \
        && [[ "$(git -C "$r" rev-list --count HEAD)" == 1 ]]
}
check "git can init, add and commit" git_works

# git-filter-repo: rewrite history to drop a path and confirm it is gone.
filter_repo_works() {
    local r="$WORK/git-filter"
    git init -q -b main "$r" || return 1
    printf 'keep\n' > "$r/keep.txt"
    printf 'secret\n' > "$r/secret.txt"
    git -C "$r" add . || return 1
    git -C "$r" -c user.name=smoke -c user.email=smoke@example.invalid commit -q -m init || return 1
    git -C "$r" filter-repo --force --quiet --invert-paths --path secret.txt || return 1
    [[ -z "$(git -C "$r" log --all --format= --name-only -- secret.txt)" ]] \
        && [[ -n "$(git -C "$r" ls-files keep.txt)" ]]
}
check "git filter-repo rewrites history (drops a path)" filter_repo_works

# ripgrep: find a known line, and only that line.
rg_works() {
    local d="$WORK/rg"
    mkdir -p "$d" \
        && printf 'alpha\nneedle 42\nomega\n' > "$d/f.txt" \
        && [[ "$(rg --no-filename --no-line-number 'needle \d+' "$d")" == "needle 42" ]]
}
check "ripgrep finds a pattern" rg_works

# vim: edit a file headlessly (Ex mode, no user vimrc) and check the result.
vim_works() {
    local f="$WORK/vim.txt"
    printf 'one\n' > "$f" \
        && vim -N -u NONE -i NONE -es -c 'normal! Gotwo' -c 'wq' "$f" </dev/null \
        && [[ "$(cat "$f")" == $'one\ntwo' ]]
}
check "vim edits a file in Ex mode" vim_works

# gh: the binary works offline; authentication is the bootstrap script's job.
check "gh runs (help, no network)" gh help
if gh auth status >/dev/null 2>&1 || [[ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]]; then
    ok "gh is authenticated (or a GH_TOKEN/GITHUB_TOKEN is set)"
else
    warn "gh is not authenticated: run 'minima-bootstrap' (or 'gh auth login') when you need GitHub"
fi

shellcheck_works() {
    printf '#!/usr/bin/env bash\necho "ok"\n' > "$WORK/s.sh" && shellcheck "$WORK/s.sh"
}
check "shellcheck lints a script" shellcheck_works

# ---------------------------------------------------------------------------
# 3. Node.js
# ---------------------------------------------------------------------------
section "Node.js"

nv=$(node --version 2>/dev/null)
if [[ "$nv" == v22.* ]]; then
    ok "Node.js $nv (the CI major, 22)"
elif [[ -n "$nv" ]]; then
    bad "Node.js 22" "Node.js is $nv, CI uses 22"
else
    bad "node" "node does not run"
fi
node_works() {
    printf 'import { createHash } from "node:crypto";\nconsole.log(createHash("sha256").update("minima").digest("hex").slice(0, 8));\n' > "$WORK/hello.mjs" \
        && [[ "$(node "$WORK/hello.mjs")" == "$(printf 'minima' | sha256sum | cut -c1-8)" ]]
}
check "node runs an ES module" node_works

NPM_DIR="${npm_config_cache:-$HOME/.npm}"
if [[ -d /opt/npm-cache-seed/_cacache ]]; then
    ok "npm cache seeded in the image"
    if [[ -d "$NPM_DIR/_cacache" ]]; then
        ok "npm cache present in $NPM_DIR"
    else
        warn "$NPM_DIR has no cache yet: run 'minima-bootstrap' (copies the seed) or npm install downloads everything"
    fi
else
    bad "npm seed" "no npm cache under /opt/npm-cache-seed: rebuild or pull the image"
fi

# ---------------------------------------------------------------------------
# 4. Rust and the Tauri 2 Linux prerequisites
# ---------------------------------------------------------------------------
section "Rust and Tauri prerequisites"

rv=$(rustc --version 2>/dev/null)
if [[ -n "$rv" ]]; then
    ok "$rv (stable, as CI)"
else
    bad "rustc" "rustc does not run (RUSTUP_HOME=${RUSTUP_HOME:-<unset>})"
fi
check "cargo fmt is installed" cargo fmt --version
check "cargo clippy is installed" cargo clippy --version

# Build and run a crate offline: compiler, linker and std work for this user.
cargo_works() {
    local d="$WORK/hello"
    mkdir -p "$d/src" \
        && printf '[package]\nname = "hello"\nversion = "0.1.0"\nedition = "2021"\n' > "$d/Cargo.toml" \
        && printf 'fn main() { println!("{}", (1..=3).sum::<u32>()); }\n' > "$d/src/main.rs" \
        && [[ "$(cd "$d" && cargo run --quiet --offline 2>&1)" == "6" ]]
}
check "cargo builds and runs a crate (offline)" cargo_works

CARGO_DIR="${CARGO_HOME:-$HOME/.cargo}"
if compgen -G "/opt/cargo-seed/registry/cache/*/*.crate" >/dev/null; then
    ok "crate cache seeded in the image ($(compgen -G '/opt/cargo-seed/registry/cache/*/*.crate' | wc -l) crates)"
    if compgen -G "$CARGO_DIR/registry/cache/*/*.crate" >/dev/null; then
        ok "crate cache present in $CARGO_DIR"
    else
        warn "$CARGO_DIR has no crates yet: run 'minima-bootstrap' (copies the seed) or the first build downloads them"
    fi
else
    bad "crate seed" "no crate cache under /opt/cargo-seed: rebuild or pull the image"
fi

for pc in webkit2gtk-4.1 javascriptcoregtk-4.1 libsoup-3.0 gtk+-3.0 ayatana-appindicator3-0.1 librsvg-2.0 openssl; do
    if pkg-config --exists "$pc"; then
        ok "pkg-config finds $pc $(pkg-config --modversion "$pc")"
    else
        bad "pkg-config $pc" "pkg-config cannot find $pc"
    fi
done
if [[ -e /usr/include/xdo.h ]]; then
    ok "libxdo headers installed"
else
    bad "libxdo" "/usr/include/xdo.h not found (libxdo-dev)"
fi

webkit_compiles() {
    printf '#include <webkit2/webkit2.h>\nint main(void) { return webkit_get_major_version() == 2 ? 0 : 1; }\n' > "$WORK/wk.c" \
        && read -r -a wk_flags <<<"$(pkg-config --cflags --libs webkit2gtk-4.1)" \
        && cc -o "$WORK/wk" "$WORK/wk.c" "${wk_flags[@]}" \
        && "$WORK/wk"
}
check "cc compiles and links a WebKitGTK 4.1 program" webkit_compiles

# shellcheck disable=SC2016 # expanded by the inner shell, on purpose
check "Xvfb starts a display (xvfb-run)" xvfb-run -a sh -c 'test -n "$DISPLAY"'
# shellcheck disable=SC2016 # expanded by the inner shell, on purpose
check "a private session D-Bus starts (dbus-run-session)" dbus-run-session -- sh -c 'test -n "$DBUS_SESSION_BUS_ADDRESS"'

# ---------------------------------------------------------------------------
# 5. What the host passed in: display, GPU, session bus. All optional:
#    builds, tests and the smoke run work headless.
# ---------------------------------------------------------------------------
section "Host integration"

if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
    check "Wayland display reachable (wayland-info)" wayland-info
elif [[ -n "${DISPLAY:-}" ]]; then
    ok "X11 display set (DISPLAY=$DISPLAY)"
else
    warn "no display: the desktop shell cannot open a window; the browser preview and the tests do not need one"
fi

if compgen -G '/dev/dri/renderD*' >/dev/null; then
    ok "GPU render node present ($(compgen -G '/dev/dri/renderD*' | head -n 1))"
else
    warn "no GPU render node: WebKitGTK renders in software"
fi

if [[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
    ok "session D-Bus available"
else
    warn "no session D-Bus: run the desktop shell under dbus-run-session"
fi

# ---------------------------------------------------------------------------
# 6. Repository (--project / --full)
# ---------------------------------------------------------------------------
if [[ "$LEVEL" != "image" ]]; then
    section "Repository"

    if [[ -z "$REPO_DIR" ]]; then
        REPO_DIR=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
    fi

    if [[ ! -f "$REPO_DIR/package.json" || ! -f "$REPO_DIR/src-tauri/Cargo.toml" ]] \
        || ! grep -q '"name": "minima"' "$REPO_DIR/package.json"; then
        bad "repository" "'$REPO_DIR' is not a Minima checkout: run 'minima-bootstrap --clone' or pass --repo DIR"
        REPO_DIR=""
    fi
fi

if [[ -n "$REPO_DIR" && "$LEVEL" != "image" ]]; then
    ok "Minima checkout found at $REPO_DIR"
    cd "$REPO_DIR" || exit 1

    if git status --porcelain >/dev/null 2>&1; then
        ok "git can read the checkout"
    else
        bad "git safe.directory" "git refuses the checkout: run 'minima-bootstrap' (adds it to safe.directory)"
    fi

    if [[ -w "$REPO_DIR" ]]; then
        ok "checkout is writable by $(id -un)"
    else
        bad "writable checkout" "$REPO_DIR is not writable by $(id -un): with rootless Podman use --userns=keep-id:uid=1000,gid=1000 (see CONTAINER.md)"
    fi

    if [[ -d node_modules/.bin ]]; then
        ok "node_modules installed"
    else
        bad "node_modules" "node_modules is missing: run 'minima-bootstrap' (or npm install)"
    fi
    if [[ -f vendor/foliate-js/.minima-revision ]]; then
        ok "Foliate engine prepared (vendor/foliate-js at $(cut -c1-12 vendor/foliate-js/.minima-revision))"
    else
        bad "Foliate" "vendor/foliate-js is missing: run 'minima-bootstrap' (npm install prepares it)"
    fi

    section "Checks, unit tests and builds"
    check "npm run check (svelte-check)" npm run check
    check "npm test (vitest)" npm test
    check "npm run build (vite)" npm run build
    check "cargo test --lib (src-tauri)" cargo test --manifest-path src-tauri/Cargo.toml --lib

    if [[ "$LEVEL" == "full" ]]; then
        section "End-to-end tests (Playwright)"
        pw_browsers() {
            npx playwright install --dry-run chromium webkit 2>/dev/null \
                | awk '/Install location:/ { print $3 }' \
                | while read -r dir; do [[ -d "$dir" ]] || { echo "missing: $dir"; exit 1; }; done
        }
        check "Playwright browsers for this @playwright/test are installed" pw_browsers
        check "npx playwright test (Chromium, WebKit)" npx playwright test
    fi
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
printf '\n%sSummary (%s level):%s %d passed, %d warnings, %d failed\n' \
    "$C_HEAD" "$LEVEL" "$C_OFF" "$PASS" "$WARN" "$FAIL"
if [[ "$FAIL" -gt 0 ]]; then
    printf '%sFailed:%s %s\n' "$C_FAIL" "$C_OFF" "${FAILED_CHECKS[*]}"
    exit 1
fi
echo "The development environment is healthy."
exit 0
