#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# Flatpak lane adapter for the provisional Fedora x86_64 target.
#
# Usage: scripts/native/flatpak.sh <action> <output-directory>
# Actions: preflight | generate | build | install | launch
#
# MINIMA_NATIVE_COMMIT is the canonical shared native-lane input: the full
# 40-hex tested/source-assessed commit. There is no positional fallback, no
# HEAD derivation and no abbreviated SHA. The manifest is read from that commit
# object (git show), never from the mutable worktree.
#
# Output lifecycle: every action requires its own fresh, empty output directory
# (or a path that does not exist yet). Existing content is never deleted or
# overwritten. `build` writes a unique flatpak-stage.* tree and publishes
# <output>/io.github.paolo_santucci.minima.flatpak; `install` and `launch` take that
# explicit file through MINIMA_FLATPAK_BUNDLE and write only their own fresh
# output directory.
#
# Explicit environment inputs (documented in packaging/flatpak/README.md):
#   MINIMA_NATIVE_COMMIT         full 40-hex tested commit (required)
#   MINIMA_FLATPAK_REPO          absolute checkout containing that commit
#   MINIMA_FOLIATE_SOURCE        absolute pinned Foliate tar.gz
#   MINIMA_NPM_CACHE             clean cache root containing only _cacache
#   MINIMA_CARGO_CACHE           clean CARGO_HOME containing registry[/git]
#   MINIMA_FLATPAK_BUNDLE        build's .flatpak artifact (install/launch)
#   MINIMA_FLATPAK_PROFILE       absolute disposable user environment
#   MINIMA_FLATPAK_BIN           flatpak executable (default: flatpak)
#   MINIMA_FLATPAK_BUILDER_BIN   flatpak-builder executable (default: flatpak-builder)
#   MINIMA_FLATPAK_LAUNCH_TIMEOUT seconds to observe a new instance (default: 15)
#
# Exit contract follows scripts/native/lib.sh: 0 requested action succeeded
# (evidence may still be pending), 1 execution failure, 2 blocked prerequisite
# or invalid invocation. A launch is `pass` only when a new Flatpak instance
# (absent from the pre-launch snapshot) is observed; otherwise it stays pending.
set -u -o pipefail

FLATPAK_SCRIPT_REPO=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=lib.sh disable=SC1091
source "$FLATPAK_SCRIPT_REPO/scripts/native/lib.sh"

FLATPAK_REPO=${MINIMA_FLATPAK_REPO:-$FLATPAK_SCRIPT_REPO}
FLATPAK_MANIFEST_REL=packaging/flatpak/io.github.paolo_santucci.minima.yml
FLATPAK_APP_ID=io.github.paolo_santucci.minima
FLATPAK_ARCH=x86_64
FLATPAK_BUNDLE=io.github.paolo_santucci.minima.flatpak
FLATPAK_RUNTIME_REF=org.gnome.Platform//51
FLATPAK_SDK_REF=org.gnome.Sdk//51
FLATPAK_RUST_EXT=org.freedesktop.Sdk.Extension.rust-stable//26.08
FLATPAK_NODE_EXT=org.freedesktop.Sdk.Extension.node22//26.08
FLATPAK_REFS=(
  "$FLATPAK_RUNTIME_REF"
  "$FLATPAK_SDK_REF"
  "$FLATPAK_RUST_EXT"
  "$FLATPAK_NODE_EXT"
)
FLATPAK_FIXTURE_REL=tests/fixtures/native-smoke/minima-smoke.epub
FLATPAK_FIXTURE_SHA256=36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46
FLATPAK_BIN=${MINIMA_FLATPAK_BIN:-flatpak}
FLATPAK_BUILDER_BIN=${MINIMA_FLATPAK_BUILDER_BIN:-flatpak-builder}
FLATPAK_OBSERVED_ARCH="unknown: architecture not observed"
FLATPAK_WEBKIT="unknown: WebKitGTK 4.1 not observed"
FLATPAK_PROFILE=""
FLATPAK_BUNDLE_PATH=""

flatpak_usage() {
  printf 'usage: scripts/native/flatpak.sh ' >&2
  printf '<preflight|generate|build|install|launch> <output-directory>\n' >&2
  exit 2
}

# The caller's output directory is lane output, not scratch space. Refuse a
# symlink, a non-directory, or any pre-existing entry so nothing is deleted or
# overwritten. This runs before native_init writes anything.
flatpak_require_fresh_output() {
  local outdir=$1 entry
  if [[ -L $outdir ]]; then
    printf 'flatpak: output directory must not be a symlink: %s\n' "$outdir" >&2
    return 1
  fi
  if [[ -e $outdir && ! -d $outdir ]]; then
    printf 'flatpak: output path is not a directory: %s\n' "$outdir" >&2
    return 1
  fi
  if [[ -d $outdir ]]; then
    entry=$(find "$outdir" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)
    if [[ -n $entry ]]; then
      printf 'flatpak: output directory must be empty: %s\n' "$outdir" >&2
      return 1
    fi
  fi
  return 0
}

flatpak_is_within() {
  [[ $1 == "$2" || $1 == "$2"/* ]]
}

flatpak_manifest_error() {
  printf '%s\n' "$1"
  return 1
}

# Extracts a top-level YAML block (finish-args, sdk-extensions) until the next
# unindented, non-comment line. The tracked manifest is ours and line-shaped,
# so this stays transparent without adding a YAML dependency.
flatpak_manifest_section() {
  awk -v key="$2:" '$0 == key { found = 1; next }
    found && /^[^[:space:]#]/ { found = 0 }
    found' "$1"
}

flatpak_manifest_has_arg() {
  # A here-string, not a pipe: with pipefail, grep -q exiting on an early match would make the
  # writer die of SIGPIPE and turn a found argument into a failure, at random.
  grep -Fq -- "- $2" <<<"$1"
}

# Returns 0 for the tracked manifest policy, 1 for a policy violation and 2 for
# a missing file. Messages go to stdout so callers can record them once.
flatpak_validate_manifest() {
  local manifest=$1 line value args extensions secret_env
  [[ -f $manifest ]] || {
    flatpak_manifest_error "manifest not found: $manifest"
    return 2
  }

  for value in "id: $FLATPAK_APP_ID" "runtime: org.gnome.Platform" \
    "sdk: org.gnome.Sdk" "command: minima"; do
    grep -Fxq "$value" "$manifest" ||
      { flatpak_manifest_error "missing manifest line: $value"; return 1; }
  done
  grep -Eq "^runtime-version: ['\"]?51['\"]?$" "$manifest" ||
    { flatpak_manifest_error "runtime-version must pin the numeric 51 branch"; return 1; }

  for value in "org.freedesktop.Sdk.Extension.rust-stable" \
    "org.freedesktop.Sdk.Extension.node22"; do
    grep -Fxq "  - $value" "$manifest" ||
      { flatpak_manifest_error "missing SDK extension: $value"; return 1; }
  done
  extensions=$(flatpak_manifest_section "$manifest" sdk-extensions)
  while IFS= read -r line; do
    [[ -z $line ]] && continue
    case $line in
      "  - org.freedesktop.Sdk.Extension.rust-stable" | \
        "  - org.freedesktop.Sdk.Extension.node22") ;;
      *)
        flatpak_manifest_error "SDK extension must be one of the two pinned unqualified IDs: $line"
        return 1
        ;;
    esac
  done <<<"$extensions"

  if grep -qi 'latest' "$manifest"; then
    flatpak_manifest_error "manifest must not select a latest ref"
    return 1
  fi

  args=$(flatpak_manifest_section "$manifest" finish-args)
  [[ -n $args ]] || { flatpak_manifest_error "finish-args block is missing"; return 1; }
  # The sandbox policy is this exact set, in two parts: the M1 display/GPU
  # grants, and the three grants the desktop sync trust boundary needs (network
  # for the host loopback callback, session bus and the Secret Service name for
  # credentials). A missing grant breaks a real flow; an extra grant widens the
  # sandbox, so anything outside the set is rejected rather than tolerated.
  local -a granted=(
    "--share=ipc"
    "--socket=wayland"
    "--socket=fallback-x11"
    "--device=dri"
    "--share=network"
    "--socket=session-bus"
    "--talk-name=org.freedesktop.secrets"
  )
  for value in "${granted[@]}"; do
    flatpak_manifest_has_arg "$args" "$value" ||
      { flatpak_manifest_error "missing finish-arg: $value"; return 1; }
  done
  while IFS= read -r line; do
    [[ -z $line ]] && continue
    case $line in
      "  - --share=ipc" | "  - --socket=wayland" | "  - --socket=fallback-x11" | \
        "  - --device=dri" | "  - --share=network" | "  - --socket=session-bus" | \
        "  - --talk-name=org.freedesktop.secrets") ;;
      *--filesystem=* | *--share=* | *--socket=* | *--device=* | *--usb* | \
        *--talk-name=* | *--own-name=* | *--allow=* | *--persist=*)
        flatpak_manifest_error "forbidden finish-arg: $line"
        return 1
        ;;
      *)
        flatpak_manifest_error "unexpected finish-arg: $line"
        return 1
        ;;
    esac
  done <<<"$args"

  for value in "type: dir" "type: file" "path: app" \
    "path: inputs/foliate.tar.gz" "path: inputs/npm-cache" \
    "path: inputs/cargo-home"; do
    grep -Fq "$value" "$manifest" ||
      { flatpak_manifest_error "missing staged offline source: $value"; return 1; }
  done
  if grep -Eq '^[[:space:]]*url:' "$manifest"; then
    flatpak_manifest_error "remote URL sources are not allowed; stage the input locally"
    return 1
  fi
  if grep -Eq '^[[:space:]]*type:[[:space:]]*(git|archive|bzr|svn|hg|shell)[[:space:]]*$' "$manifest"; then
    flatpak_manifest_error "only staged dir/file sources are allowed"
    return 1
  fi

  for value in "npm ci --offline" "MINIMA_FOLIATE_SOURCE=" \
    "--no-bundle -- --locked" "CARGO_NET_OFFLINE" \
    "append-path: /usr/lib/sdk/rust-stable/bin:/usr/lib/sdk/node22/bin" \
    "Exec=minima %u" "MimeType=x-scheme-handler/minima;"; do
    grep -Fq -- "$value" "$manifest" ||
      { flatpak_manifest_error "missing offline/locked build detail: $value"; return 1; }
  done
  if grep -Eq 'npm[[:space:]]+install' "$manifest"; then
    flatpak_manifest_error "npm install is not allowed; the lane requires npm ci"
    return 1
  fi

  secret_env=$(awk '
    /^[[:space:]]*secret-env:[[:space:]]*$/ { capture = 1; next }
    capture {
      if ($0 ~ /^[[:space:]]*-[[:space:]]+/) {
        sub(/^[[:space:]]*-[[:space:]]+/, "")
        sub(/[[:space:]]+$/, "")
        print
        next
      }
      capture = 0
    }' "$manifest")
  if grep -Eq '^[[:space:]]*secret-env:' "$manifest" &&
    [[ $secret_env != "VITE_MINIMA_DROPBOX_APP_KEY" ]]; then
    flatpak_manifest_error "secret-env must contain only VITE_MINIMA_DROPBOX_APP_KEY"
    return 1
  fi

  return 0
}

flatpak_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

flatpak_git_blob_sha256() {
  local ref=$1
  if command -v sha256sum >/dev/null 2>&1; then
    git -C "$FLATPAK_REPO" show "$ref" | sha256sum | awk '{print $1}'
  else
    git -C "$FLATPAK_REPO" show "$ref" | shasum -a 256 | awk '{print $1}'
  fi
}

flatpak_os_field() {
  awk -F= -v key="$1" '$1 == key { sub(/^[^=]*=/, ""); gsub(/^"|"$/, ""); print; exit }' \
    /etc/os-release 2>/dev/null
}

flatpak_require_checkout() {
  if [[ -z $FLATPAK_REPO || $FLATPAK_REPO != /* || ! -d $FLATPAK_REPO ]]; then
    native_require_value "Git checkout (MINIMA_FLATPAK_REPO)" ""
    native_block "Git checkout containing MINIMA_NATIVE_COMMIT (MINIMA_FLATPAK_REPO)" \
      G1 LINUX-14.3 AC-01
    return 1
  fi
  if ! command -v git >/dev/null 2>&1; then
    native_require_command git
    native_block "git CLI" G1 LINUX-14.3 AC-01
    return 1
  fi
  if ! git -C "$FLATPAK_REPO" rev-parse --git-dir >/dev/null 2>&1; then
    native_require_value "Git checkout (MINIMA_FLATPAK_REPO)" ""
    native_block "Git checkout containing MINIMA_NATIVE_COMMIT (MINIMA_FLATPAK_REPO)" \
      G1 LINUX-14.3 AC-01
    return 1
  fi
  if ! git -C "$FLATPAK_REPO" cat-file -e "$NATIVE_COMMIT^{commit}" 2>/dev/null; then
    native_require_value "MINIMA_NATIVE_COMMIT present in the checkout" ""
    native_block "tested commit MINIMA_NATIVE_COMMIT in the checkout" G1 LINUX-14.3 AC-01
    return 1
  fi
  return 0
}

# The manifest, like the app source, comes from the tested commit object. The
# worktree copy is never read or trusted.
flatpak_materialize_manifest() {
  local destination=$1
  if ! git -C "$FLATPAK_REPO" show "$NATIVE_COMMIT:$FLATPAK_MANIFEST_REL" \
    >"$destination" 2>/dev/null; then
    native_require_value "$FLATPAK_MANIFEST_REL at MINIMA_NATIVE_COMMIT" ""
    native_block "tracked Flatpak manifest at the tested commit" G1 LINUX-14.3 AC-01
    return 1
  fi
  native_add_command "git -C <repo> show $NATIVE_COMMIT:$FLATPAK_MANIFEST_REL"
  return 0
}

flatpak_materialize_and_validate() {
  local destination=$1 message rc
  flatpak_materialize_manifest "$destination" || return 1
  message=$(flatpak_validate_manifest "$destination" 2>&1)
  rc=$?
  if ((rc != 0)); then
    message=${message//$'\n'/ }
    if ((rc == 2)); then
      native_require_value "tracked Flatpak manifest" ""
      native_block "tracked Flatpak manifest at the tested commit: $message" \
        G1 LINUX-14.3 AC-01
      return 1
    fi
    native_fail "Flatpak manifest policy: $message"
    flatpak_sanitize_log
    native_finish
  fi
  native_add_input "$FLATPAK_MANIFEST_REL" "$(flatpak_sha256 "$destination")"
  return 0
}

flatpak_require_binary() {
  local label=$1 binary=$2
  native_require_command "$binary"
  command -v "$binary" >/dev/null 2>&1 && return 0
  native_block "$label" G1 LINUX-14.3 AC-01
  return 1
}

flatpak_check_toolchain() {
  local out ref sdk_ok=0 flatpak_ok=0
  if flatpak_require_binary "flatpak CLI" "$FLATPAK_BIN"; then
    flatpak_ok=1
  fi
  if flatpak_require_binary "flatpak-builder" "$FLATPAK_BUILDER_BIN"; then
    out=$("$FLATPAK_BUILDER_BIN" --version 2>/dev/null) && \
      native_set_tool flatpak-builder "${out##* }"
    native_add_command "$FLATPAK_BUILDER_BIN --version"
  fi
  native_require_command tar
  command -v tar >/dev/null 2>&1 ||
    native_block "tar CLI for commit-bound staging" G1 LINUX-14.3 AC-01

  # Record the host architecture even when the Flatpak CLI is absent, so the
  # blocker stays precise; the x86_64 target is fixed by the provisional spec.
  if out=$("$FLATPAK_BIN" --default-arch 2>/dev/null) && [[ -n $out ]]; then
    FLATPAK_OBSERVED_ARCH=$out
  else
    FLATPAK_OBSERVED_ARCH=$(uname -m)
  fi
  if [[ $FLATPAK_OBSERVED_ARCH != "$FLATPAK_ARCH" ]]; then
    native_require_value "x86_64 Flatpak architecture" ""
    native_block "x86_64 Flatpak target (observed: $FLATPAK_OBSERVED_ARCH)" \
      G1 LINUX-14.3 AC-01
  fi

  ((flatpak_ok == 1)) || return 0

  out=$("$FLATPAK_BIN" --version 2>/dev/null) && native_set_tool flatpak "${out##* }"
  native_add_command "$FLATPAK_BIN --version"

  # Record the exact installed OSTree revision of every named ref; never fall
  # back to another branch when one is absent.
  for ref in "${FLATPAK_REFS[@]}"; do
    if out=$("$FLATPAK_BIN" info --show-commit "$ref" 2>/dev/null) && \
      [[ $out =~ ^[0-9a-f]{64}$ ]]; then
      native_set_tool "$ref" "$out"
      native_add_command "$FLATPAK_BIN info --show-commit $ref"
      [[ $ref == "$FLATPAK_SDK_REF" ]] && sdk_ok=1
    else
      native_require_value "$ref" ""
      native_block "$ref (named Flatpak runtime/SDK/extension)" G1 LINUX-14.3 AC-01
    fi
  done

  if ((sdk_ok == 1)); then
    if out=$("$FLATPAK_BIN" run --command=pkg-config "$FLATPAK_SDK_REF" \
      --modversion webkit2gtk-4.1 2>/dev/null) && [[ -n $out ]]; then
      FLATPAK_WEBKIT=$out
      native_set_tool webkit2gtk-4.1 "$out"
      native_add_command "$FLATPAK_BIN run --command=pkg-config $FLATPAK_SDK_REF --modversion webkit2gtk-4.1"
    else
      native_require_value "webkit2gtk-4.1 in $FLATPAK_SDK_REF" ""
      native_block "WebKitGTK 4.1 in $FLATPAK_SDK_REF" G1 LINUX-14.3 AC-01
    fi
  fi
}

# Reject symlinks and special files before any cache content is copied into the
# build. Cargo credentials/config and npm logs/config live outside the staged
# subtrees and are never read.
flatpak_assert_safe_tree() {
  local directory=$1 label=$2 unsafe
  unsafe=$(find "$directory" ! -type f ! -type d -print -quit 2>/dev/null)
  if [[ -n $unsafe ]]; then
    native_require_value "$label (no symlinks or special files)" ""
    native_block "safe dependency cache tree ($label)" G1 LINUX-14.3 AC-01
    return 1
  fi
  return 0
}

# Requires one explicit, non-empty trusted cache subtree and records only that
# subtree as the provenance input.
flatpak_check_cache_subtree() {
  local root=$1 subtree=$2 label=$3 directory entry
  if [[ -z $root || $root != /* || -L $root || ! -d $root || ! -r $root ]] ||
    [[ -L $root/$subtree || ! -d $root/$subtree || ! -r $root/$subtree ]]; then
    native_require_value "$label" ""
    native_block "trusted dependency cache subtree ($label)" G1 LINUX-14.3 AC-01
    return 1
  fi
  directory=$root/$subtree
  entry=$(find "$directory" -mindepth 1 -print -quit 2>/dev/null)
  if [[ -z $entry ]]; then
    native_require_value "$label" ""
    native_block "non-empty trusted dependency cache subtree ($label)" \
      G1 LINUX-14.3 AC-01
    return 1
  fi
  flatpak_assert_safe_tree "$directory" "$label" || return 1
  native_add_input "$label" null
  return 0
}

flatpak_check_inputs() {
  local value=${MINIMA_FOLIATE_SOURCE:-} cargo=${MINIMA_CARGO_CACHE:-}
  if [[ -n $value && $value == /* && ! -L $value && -f $value && -r $value ]]; then
    native_add_input "$value" "$(flatpak_sha256 "$value")"
  else
    native_require_value "MINIMA_FOLIATE_SOURCE" ""
    native_block "offline Foliate source archive (MINIMA_FOLIATE_SOURCE)" \
      G1 LINUX-14.3 AC-01
  fi
  flatpak_check_cache_subtree "${MINIMA_NPM_CACHE:-}" _cacache \
    "MINIMA_NPM_CACHE/_cacache"
  flatpak_check_cache_subtree "$cargo" registry "MINIMA_CARGO_CACHE/registry"
  if [[ -n $cargo && (-e "$cargo/git" || -L "$cargo/git") ]]; then
    flatpak_check_cache_subtree "$cargo" git "MINIMA_CARGO_CACHE/git"
  fi
}

flatpak_record_locks() {
  local lock sha cargo_sha=""
  for lock in package-lock.json src-tauri/Cargo.lock; do
    if ! git -C "$FLATPAK_REPO" cat-file -e "$NATIVE_COMMIT:$lock" 2>/dev/null; then
      native_require_value "$lock at MINIMA_NATIVE_COMMIT" ""
      native_block "tracked lockfile $lock at the tested commit" G1 LINUX-14.3 AC-01
      continue
    fi
    sha=$(flatpak_git_blob_sha256 "$NATIVE_COMMIT:$lock")
    native_add_input "$lock" "$sha"
    [[ $lock == src-tauri/Cargo.lock ]] && cargo_sha=$sha
  done
  if [[ -n $cargo_sha ]]; then
    native_set_lock_proof "src-tauri/Cargo.lock" "$cargo_sha"
  fi
}

flatpak_record_runtime() {
  local os_name os_version arch=$FLATPAK_OBSERVED_ARCH webkit=$FLATPAK_WEBKIT
  os_name=$(flatpak_os_field NAME)
  [[ -n $os_name ]] || os_name="unknown: NAME is missing from /etc/os-release"
  os_version=$(flatpak_os_field VERSION_ID)
  [[ -n $os_version ]] || os_version="unknown: VERSION_ID is missing from /etc/os-release"
  [[ -n $arch ]] || arch="unknown: architecture not observed"
  [[ -n $webkit ]] || webkit="unknown: WebKitGTK 4.1 not observed"
  native_set_runtime "$os_name" "$os_version" "$arch" desktop "$webkit"
  native_set_runner "host: $os_name $os_version $arch"
}

flatpak_check_fixture() {
  local app_root=${1:-} fixture actual
  [[ -n $app_root ]] || return 0
  fixture="$app_root/$FLATPAK_FIXTURE_REL"
  [[ -f $fixture ]] || return 0
  actual=$(flatpak_sha256 "$fixture")
  if [[ $actual != "$FLATPAK_FIXTURE_SHA256" ]]; then
    flatpak_execution_failure "shared smoke fixture digest does not match docs/native-smoke.md"
  fi
}

flatpak_enable_native() {
  native_enable_native "$FLATPAK_APP_ID" "$FLATPAK_FIXTURE_SHA256"
}

flatpak_sanitize_log() {
  local expression
  [[ -f $NATIVE_LOG ]] || return 0
  expression="s|$NATIVE_OUTDIR|<output>|g"
  if [[ -n $FLATPAK_PROFILE ]]; then
    expression="$expression;s|$FLATPAK_PROFILE|<profile>|g"
  fi
  if [[ -n $FLATPAK_REPO ]]; then
    expression="$expression;s|$FLATPAK_REPO|<repo>|g"
  fi
  if [[ -n ${HOME:-} && ${HOME:-} != / ]]; then
    expression="$expression;s|$HOME|<home>|g"
  fi
  if sed -e "$expression" "$NATIVE_LOG" >"$NATIVE_LOG.tmp"; then
    mv -f "$NATIVE_LOG.tmp" "$NATIVE_LOG"
  else
    rm -f "$NATIVE_LOG.tmp"
  fi
}

flatpak_execution_failure() {
  native_fail "$1"
  flatpak_sanitize_log
  native_finish
}

flatpak_stage_app() {
  local stage=$1 app
  app="$stage/app"
  mkdir -p "$app" || flatpak_execution_failure "cannot create the staged application directory"
  if ! git -C "$FLATPAK_REPO" archive --format=tar "$NATIVE_COMMIT" |
    tar -x -C "$app"; then
    flatpak_execution_failure "cannot stage the tested commit $NATIVE_COMMIT"
  fi
  native_add_command "git -C <repo> archive $NATIVE_COMMIT | tar -x -C <stage>/app"
  if [[ ! -f "$app/$FLATPAK_MANIFEST_REL" ]]; then
    flatpak_execution_failure "the tested commit does not contain the tracked Flatpak manifest"
  fi
  if [[ "$(flatpak_sha256 "$app/$FLATPAK_MANIFEST_REL")" != \
    "$(flatpak_sha256 "$stage/manifest.yml")" ]]; then
    flatpak_execution_failure "the staged manifest does not match the tested commit"
  fi
}

# Copies only the trusted package-cache subtrees. Cargo credentials/config,
# npm logs/config and any other cache-root file stay outside the build.
# Copies exactly the verified regular, non-symlink archive into the fresh stage
# and makes it read-only. A failed or mismatched copy aborts before the builder.
flatpak_stage_foliate() {
  local stage=$1
  local source=${MINIMA_FOLIATE_SOURCE:-}
  local target="$stage/inputs/foliate.tar.gz"
  mkdir -p "$stage/inputs" ||
    flatpak_execution_failure "cannot create the staged input directory"
  if [[ -L $source || ! -f $source || ! -r $source ]]; then
    native_require_value "MINIMA_FOLIATE_SOURCE (regular readable non-symlink file)" ""
    native_block "verified Foliate source archive (MINIMA_FOLIATE_SOURCE)" \
      G1 LINUX-14.3 AC-01
    native_finish
  fi
  if ! cp -- "$source" "$target"; then
    flatpak_execution_failure "cannot stage MINIMA_FOLIATE_SOURCE"
  fi
  if [[ -L $target || ! -f $target ]] || ! cmp -s -- "$source" "$target"; then
    flatpak_execution_failure "staged Foliate archive does not match MINIMA_FOLIATE_SOURCE"
  fi
  if ! chmod 0444 "$target"; then
    flatpak_execution_failure "cannot make the staged Foliate archive read-only"
  fi
}

flatpak_stage_caches() {
  local stage=$1 npm=${MINIMA_NPM_CACHE:-} cargo=${MINIMA_CARGO_CACHE:-} directory
  mkdir -p "$stage/inputs/npm-cache" "$stage/inputs/cargo-home" ||
    flatpak_execution_failure "cannot create the staged cache directories"
  cp -a "$npm/_cacache" "$stage/inputs/npm-cache/_cacache" ||
    flatpak_execution_failure "cannot stage MINIMA_NPM_CACHE/_cacache"
  cp -a "$cargo/registry" "$stage/inputs/cargo-home/registry" ||
    flatpak_execution_failure "cannot stage MINIMA_CARGO_CACHE/registry"
  if [[ -d "$cargo/git" ]]; then
    cp -a "$cargo/git" "$stage/inputs/cargo-home/git" ||
      flatpak_execution_failure "cannot stage MINIMA_CARGO_CACHE/git"
  fi
  for directory in "$stage/inputs/npm-cache/_cacache" \
    "$stage/inputs/cargo-home/registry" "$stage/inputs/cargo-home/git"; do
    [[ -d $directory ]] || continue
    if [[ -n $(find "$directory" ! -type f ! -type d -print -quit 2>/dev/null) ]]; then
      flatpak_execution_failure "staged dependency cache contains unsafe entries"
    fi
  done
}

# The disposable profile and every XDG directory it redirects must stay outside
# the real HOME and inside the profile. Symlink escapes are rejected before any
# Flatpak command can write into a personal profile.
flatpak_resolve_profile() {
  local value=${MINIMA_FLATPAK_PROFILE:-} resolved home rel target resolved_target
  if [[ -z $value || $value != /* || $value == / ||
    $value == */../* || $value == */.. ]]; then
    native_require_value "MINIMA_FLATPAK_PROFILE" ""
    native_block "explicit disposable Flatpak user environment (MINIMA_FLATPAK_PROFILE)" \
      G1 LINUX-14.3 AC-01
    return 1
  fi
  home=$(realpath -m "${HOME:-/}") || home=${HOME:-/}
  resolved=$(realpath -m "$value") || {
    native_require_value "resolvable MINIMA_FLATPAK_PROFILE" ""
    native_block "explicit disposable Flatpak user environment (MINIMA_FLATPAK_PROFILE)" \
      G1 LINUX-14.3 AC-01
    return 1
  }
  if [[ $resolved == / || $resolved == "$home" ]] ||
    flatpak_is_within "$resolved" "$home" || flatpak_is_within "$home" "$resolved"; then
    native_require_value "MINIMA_FLATPAK_PROFILE (outside the real HOME)" ""
    native_block "explicit disposable Flatpak user environment (MINIMA_FLATPAK_PROFILE)" \
      G1 LINUX-14.3 AC-01
    return 1
  fi
  if [[ -e $resolved && ! -d $resolved ]]; then
    native_require_value "MINIMA_FLATPAK_PROFILE directory" ""
    native_block "explicit disposable Flatpak user environment (MINIMA_FLATPAK_PROFILE)" \
      G1 LINUX-14.3 AC-01
    return 1
  fi
  mkdir -p "$resolved" || flatpak_execution_failure "cannot create the disposable Flatpak profile"
  resolved=$(cd "$resolved" && pwd -P) || \
    flatpak_execution_failure "cannot resolve the disposable Flatpak profile"

  for rel in .local .local/share .config .cache .local/state; do
    target="$resolved/$rel"
    if [[ -L $target ]]; then
      resolved_target=$(readlink -f -- "$target" 2>/dev/null) || resolved_target=""
      if [[ -z $resolved_target ]] || ! flatpak_is_within "$resolved_target" "$resolved"; then
        native_require_value "XDG directory inside MINIMA_FLATPAK_PROFILE ($rel)" ""
        native_block "XDG base directory escapes the disposable Flatpak profile ($rel)" \
          G1 LINUX-14.3 AC-01
        return 1
      fi
    elif [[ -e $target ]]; then
      if [[ ! -d $target ]]; then
        native_require_value "XDG directory inside MINIMA_FLATPAK_PROFILE ($rel)" ""
        native_block "XDG base directory escapes the disposable Flatpak profile ($rel)" \
          G1 LINUX-14.3 AC-01
        return 1
      fi
      resolved_target=$(cd "$target" && pwd -P) || resolved_target=""
      if [[ -z $resolved_target ]] || ! flatpak_is_within "$resolved_target" "$resolved"; then
        native_require_value "XDG directory inside MINIMA_FLATPAK_PROFILE ($rel)" ""
        native_block "XDG base directory escapes the disposable Flatpak profile ($rel)" \
          G1 LINUX-14.3 AC-01
        return 1
      fi
    fi
  done
  FLATPAK_PROFILE=$resolved
  return 0
}

# Flatpak's per-user installation and app data follow HOME and the XDG base
# directories. Redirect all of them into the disposable profile so an inherited
# XDG_DATA_HOME cannot silently reuse the operator's personal installation.
flatpak_in_profile() {
  HOME="$FLATPAK_PROFILE" \
    XDG_DATA_HOME="$FLATPAK_PROFILE/.local/share" \
    XDG_CONFIG_HOME="$FLATPAK_PROFILE/.config" \
    XDG_CACHE_HOME="$FLATPAK_PROFILE/.cache" \
    XDG_STATE_HOME="$FLATPAK_PROFILE/.local/state" \
    "$@"
}

flatpak_require_profile_runtime() {
  if flatpak_in_profile "$FLATPAK_BIN" --user info "$FLATPAK_RUNTIME_REF" \
    >/dev/null 2>&1; then
    return 0
  fi
  native_require_value "$FLATPAK_RUNTIME_REF in the disposable profile" ""
  native_block "runtime in disposable Flatpak user environment ($FLATPAK_RUNTIME_REF)" \
    G1 LINUX-14.3 AC-01
  return 1
}

flatpak_resolve_bundle() {
  local value=${MINIMA_FLATPAK_BUNDLE:-}
  if [[ -z $value || $value != /* || -L $value || ! -f $value ]]; then
    native_require_value "MINIMA_FLATPAK_BUNDLE" ""
    native_block "built Flatpak bundle (MINIMA_FLATPAK_BUNDLE)" G1 LINUX-14.3 AC-01
    return 1
  fi
  FLATPAK_BUNDLE_PATH=$value
  return 0
}

flatpak_preflight() {
  flatpak_require_checkout || native_finish
  flatpak_materialize_and_validate "$NATIVE_OUTDIR/manifest.yml" || native_finish
  flatpak_check_toolchain
  flatpak_check_inputs
  flatpak_record_locks
  flatpak_record_runtime
  native_action_complete
  native_finish
}

flatpak_generate() {
  flatpak_require_checkout || native_finish
  flatpak_materialize_and_validate "$NATIVE_OUTDIR/manifest.yml" || native_finish
  native_add_command "static validation of $FLATPAK_MANIFEST_REL at $NATIVE_COMMIT"
  native_action_complete
  native_finish
}

flatpak_build() {
  local stage bundle sha
  flatpak_require_checkout || native_finish
  flatpak_check_toolchain
  flatpak_check_inputs
  flatpak_record_locks
  flatpak_record_runtime
  if [[ -n $NATIVE_PREREQUISITE ]]; then
    native_finish
  fi

  stage=$(mktemp -d "$NATIVE_OUTDIR/flatpak-stage.XXXXXX") || \
    flatpak_execution_failure "cannot create a unique staging directory"
  flatpak_materialize_and_validate "$stage/manifest.yml" || native_finish
  flatpak_stage_app "$stage"
  flatpak_stage_foliate "$stage"
  flatpak_stage_caches "$stage"

  local -a builder_cmd=(
    "$FLATPAK_BUILDER_BIN" --force-clean --sandbox --disable-download
    --arch="$FLATPAK_ARCH" --repo "$stage/repo" "$stage/build"
    "$stage/manifest.yml"
  )
  native_add_command "${builder_cmd[*]}"
  if ! "${builder_cmd[@]}" >"$NATIVE_LOG" 2>&1; then
    flatpak_execution_failure "flatpak-builder exited non-zero"
  fi

  bundle="$NATIVE_OUTDIR/$FLATPAK_BUNDLE"
  if [[ -e $bundle ]]; then
    flatpak_execution_failure "refusing to overwrite an existing bundle artifact"
  fi
  local -a bundle_cmd=(
    "$FLATPAK_BIN" build-bundle --arch="$FLATPAK_ARCH"
    "$stage/repo" "$bundle" "$FLATPAK_APP_ID"
  )
  native_add_command "${bundle_cmd[*]}"
  if ! "${bundle_cmd[@]}" >>"$NATIVE_LOG" 2>&1; then
    flatpak_execution_failure "flatpak build-bundle exited non-zero"
  fi

  sha=$(flatpak_sha256 "$bundle")
  if [[ ! $sha =~ ^[0-9a-f]{64}$ ]]; then
    flatpak_execution_failure "cannot digest the exported Flatpak bundle"
  fi
  native_set_package "$FLATPAK_BUNDLE" "$sha"
  flatpak_check_fixture "$stage/app"
  flatpak_enable_native
  native_mark_step build pass
  native_action_complete
  flatpak_sanitize_log
  native_finish
}

flatpak_install() {
  local sha
  flatpak_require_binary "flatpak CLI" "$FLATPAK_BIN"
  flatpak_resolve_bundle || native_finish
  sha=$(flatpak_sha256 "$FLATPAK_BUNDLE_PATH")
  if [[ ! $sha =~ ^[0-9a-f]{64}$ ]]; then
    flatpak_execution_failure "cannot digest MINIMA_FLATPAK_BUNDLE"
  fi
  native_set_package "$FLATPAK_BUNDLE" "$sha"
  flatpak_resolve_profile || native_finish
  flatpak_require_profile_runtime || true
  if [[ -n $NATIVE_PREREQUISITE ]]; then
    native_finish
  fi

  local -a install_cmd=(
    "$FLATPAK_BIN" --user install --noninteractive --no-deps "$FLATPAK_BUNDLE_PATH"
  )
  native_add_command "$FLATPAK_BIN --user install --noninteractive --no-deps <bundle>"
  if ! flatpak_in_profile "${install_cmd[@]}" >>"$NATIVE_LOG" 2>&1; then
    flatpak_execution_failure "flatpak install exited non-zero"
  fi

  flatpak_enable_native
  native_mark_step install pass
  native_action_complete
  flatpak_sanitize_log
  native_finish
}

flatpak_list_instances() {
  flatpak_in_profile "$FLATPAK_BIN" ps --columns=instance,application 2>/dev/null |
    awk -v app="$FLATPAK_APP_ID" '$2 == app { print $1 }'
}

flatpak_instance_is_new() {
  local instance=$1 prior=$2 prior_line
  [[ -n $prior ]] || return 0
  while IFS= read -r prior_line; do
    [[ $prior_line == "$instance" ]] && return 1
  done <<<"$prior"
  return 0
}

flatpak_launch() {
  local sha before current instance timeout deadline launched=0
  local status_file="$NATIVE_OUTDIR/.launch-status"
  flatpak_require_binary "flatpak CLI" "$FLATPAK_BIN"
  flatpak_resolve_bundle || native_finish
  sha=$(flatpak_sha256 "$FLATPAK_BUNDLE_PATH")
  if [[ ! $sha =~ ^[0-9a-f]{64}$ ]]; then
    flatpak_execution_failure "cannot digest MINIMA_FLATPAK_BUNDLE"
  fi
  native_set_package "$FLATPAK_BUNDLE" "$sha"
  flatpak_resolve_profile || native_finish
  if [[ -n $NATIVE_PREREQUISITE ]]; then
    native_finish
  fi

  if ! flatpak_in_profile "$FLATPAK_BIN" --user info "$FLATPAK_APP_ID" \
    >/dev/null 2>&1; then
    native_require_value "installed $FLATPAK_APP_ID in the disposable profile" ""
    native_block "installed application in disposable Flatpak user environment" \
      G1 LINUX-14.3 AC-01
    native_finish
  fi

  flatpak_check_fixture
  flatpak_enable_native

  # A new instance is required. An instance already present before this action
  # can never satisfy launch, and a bounded observation that sees none stays
  # pending rather than becoming a false pass.
  before=$(flatpak_list_instances)
  native_add_command "$FLATPAK_BIN run $FLATPAK_APP_ID (new instance required)"
  (
    flatpak_in_profile "$FLATPAK_BIN" run "$FLATPAK_APP_ID"
    printf '%s' "$?" >"$status_file"
  ) >>"$NATIVE_LOG" 2>&1 &

  timeout=${MINIMA_FLATPAK_LAUNCH_TIMEOUT:-15}
  [[ $timeout =~ ^[0-9]+$ ]] || timeout=15
  deadline=$((SECONDS + timeout))
  while ((SECONDS < deadline)); do
    current=$(flatpak_list_instances)
    while IFS= read -r instance; do
      [[ -n $instance ]] || continue
      if flatpak_instance_is_new "$instance" "$before"; then
        launched=1
        break 2
      fi
    done <<<"$current"
    [[ -f $status_file ]] && break
    sleep 1
  done

  if ((launched == 1)); then
    native_mark_step launch pass
  elif [[ -f $status_file ]]; then
    flatpak_execution_failure "flatpak run exited before a new instance appeared"
  else
    printf 'flatpak: no new instance for %s within %ss; leaving launch pending\n' \
      "$FLATPAK_APP_ID" "$timeout" >&2
    native_mark_step launch pending
  fi
  native_action_complete
  flatpak_sanitize_log
  native_finish
}

main() {
  [[ $# -eq 2 ]] || flatpak_usage
  local action=$1 outdir=$2 commit=${MINIMA_NATIVE_COMMIT:-}
  if [[ -z $commit ]]; then
    printf 'flatpak: MINIMA_NATIVE_COMMIT is required (full 40-hex tested SHA)\n' >&2
    exit 2
  fi
  flatpak_require_fresh_output "$outdir" || exit 2
  native_parse_args flatpak "$action" "$outdir" "$commit"
  native_init
  native_set_generation "scripts/native/flatpak.sh $action $outdir $commit"
  case $action in
    preflight) flatpak_preflight ;;
    generate) flatpak_generate ;;
    build) flatpak_build ;;
    install) flatpak_install ;;
    launch) flatpak_launch ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
