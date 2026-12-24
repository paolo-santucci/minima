#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# iOS simulator lane for minima.
#
# Usage (from the repository root):
#   scripts/native/ios.sh <preflight|generate|build|install|launch> <output-directory>
#
# The tested commit is the canonical MINIMA_NATIVE_COMMIT environment value and
# must be the exact full 40-hex SHA. The lane never signs and never runs a
# direct Xcode build: the source-traced Tauri CLI recipe owns generation and the
# build, and `xcrun simctl` only installs/launches the resulting simulator app.
# Run on an Apple Silicon macOS host with the aarch64-apple-ios-sim Rust target.
#
# Explicit host inputs:
#   MINIMA_NATIVE_COMMIT   exact tested commit (canonical, required)
#   MINIMA_IOS_UDID        already booted, disposable simulator UDID
#   MINIMA_FOLIATE_SOURCE  verified local Foliate archive used by `npm ci`
#
# `generate` starts from the tracked lockfiles plus that archive: it runs
# `npm ci` first and validates the installed local CLI afterwards, so a clean
# checkout is not blocked for lacking node_modules. The UDID is never written to
# provenance or logs; commands and captured output are redacted to `<UDID>`.
#
# Install and launch verify the built .app Info.plist CFBundleIdentifier with
# `plutil -extract` before mutating or launching the simulator. An unverifiable
# or mismatched bundle stops before the device command; a failure to write the
# action-log header is also a controlled failure before that command.
#
# The native shape carries the stable app ID and the checked-in smoke fixture
# digest. Successful install/launch commands are recorded as observed passes.
# A build stays `pending` because the `.app` is a directory: its package archive
# and SHA-256 belong to the operator, and no build pass is claimed until that
# digest is recorded. lockProof also stays null until an actual simulator log
# plus negative-drift proof exists.
#
# Exit contract follows scripts/native/lib.sh: 0 requested action succeeded
# (evidence may still be pending), 1 execution failure, 2 blocked prerequisite
# or invalid invocation.

set -euo pipefail

# Resolve lib.sh without external path tools so a deliberately minimal PATH can
# still exercise the blocked preflight path in contract tests.
IOS_SOURCE=${BASH_SOURCE[0]}
IOS_SCRIPT_DIR=${IOS_SOURCE%/*}
if [[ $IOS_SCRIPT_DIR == "$IOS_SOURCE" ]]; then
  IOS_SCRIPT_DIR=.
fi
# shellcheck source=scripts/native/lib.sh
source "$IOS_SCRIPT_DIR/lib.sh"

readonly IOS_APP_ID="io.github.paolosantucci.minima"
readonly IOS_FIXTURE="tests/fixtures/native-smoke/minima-smoke.epub"
readonly IOS_PROJECT="src-tauri/gen/apple/minima.xcodeproj"
readonly IOS_SCHEME="${IOS_PROJECT}/xcshareddata/xcschemes/minima_iOS.xcscheme"
readonly IOS_APP="src-tauri/gen/apple/build/arm64-sim/Minima.app"
readonly IOS_INFO_PLIST="${IOS_APP}/Info.plist"
readonly IOS_INIT_COMMAND="npm run tauri -- ios init --ci --skip-targets-install"
readonly IOS_BUILD_COMMAND="npm run tauri -- ios build --debug --target aarch64-sim --no-sign --ci -- --locked"
readonly IOS_RUST_TARGET="aarch64-apple-ios-sim"
readonly IOS_UDID_PATTERN='^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'

# Only the selected booted simulator is redacted; an arbitrary value from the
# environment never reaches provenance or captured output.
IOS_SELECTED_UDID=""

# Keep log lines free of the checkout, home directory and simulator identity
# without hiding the command's own exit status (see ios_run).
ios_sanitize_line() {
  local line=$1
  line=${line//"$PWD"/<repo>}
  if [[ -n ${IOS_SELECTED_UDID:-} ]]; then
    line=${line//"$IOS_SELECTED_UDID"/<UDID>}
  fi
  native_sanitize "$line"
  printf '\n'
}

# Run one platform command, append its sanitized output to the action log and
# stop the lane on the first failure. The caller's `if` keeps `set -e` from
# skipping provenance; pipefail reports the command's status through the loop.
ios_run() {
  local label=$1
  shift
  # Open the log before the command: if the header cannot be written, the
  # device command must not run. The command is recorded only after that point.
  if ! printf '== %s ==\n' "$label" >>"$NATIVE_LOG"; then
    native_fail "cannot write the action log; refused to run $label"
    native_finish
  fi
  native_add_command "$label"
  if ! "$@" 2>&1 | while IFS= read -r line; do
    ios_sanitize_line "$line"
  done >>"$NATIVE_LOG"; then
    native_fail "$label failed; see $(native_sanitize "$NATIVE_LOG")"
    native_finish
  fi
}

ios_record_inputs() {
  native_add_input "package-lock.json" null
  native_add_input "src-tauri/Cargo.lock" null
  native_add_input "MINIMA_FOLIATE_SOURCE" null
}

# Populate the native shape only when the checked-in fixture digest can be read;
# the app ID is the stable product identifier, never the target of a copy.
ios_enable_native() {
  local sha=""
  if [[ -f $IOS_FIXTURE ]]; then
    sha=$(node -e '
const {createHash}=require("node:crypto");
const fs=require("node:fs");
const bytes=fs.readFileSync(process.argv[1]);
process.stdout.write(createHash("sha256").update(bytes).digest("hex"));
' "$IOS_FIXTURE" 2>/dev/null || true)
  fi
  if [[ $sha =~ ^[0-9a-f]{64}$ ]]; then
    native_enable_native "$IOS_APP_ID" "$sha"
  fi
}

# Preflight/build/install/launch require the local CLI. Generate checks it only
# after `npm ci`, so a clean checkout is allowed to bootstrap it from the locks.
ios_check_local_cli() {
  local tauri_version=""
  if [[ -x node_modules/.bin/tauri ]]; then
    if tauri_version=$(node_modules/.bin/tauri --version 2>/dev/null); then
      native_set_tool "tauri-cli" "${tauri_version%%$'\n'*}"
      native_add_command "node_modules/.bin/tauri --version"
      return 0
    fi
  fi
  native_require_value "local Tauri CLI (node_modules/.bin/tauri)" ""
}

ios_require_local_cli_after_install() {
  local tauri_version=""
  if [[ ! -x node_modules/.bin/tauri ]]; then
    native_fail "npm ci did not install node_modules/.bin/tauri"
    native_finish
  fi
  if ! tauri_version=$(node_modules/.bin/tauri --version 2>/dev/null); then
    native_fail "local Tauri CLI does not run after npm ci"
    native_finish
  fi
  native_set_tool "tauri-cli" "${tauri_version%%$'\n'*}"
  native_add_command "node_modules/.bin/tauri --version"
}

# Read-only host/tool inventory. Every absent item is accumulated with its
# exact label; the caller turns that inventory into one blocked disposition.
ios_collect_host_facts() {
  local require_local_cli=${1:-1}
  local host="" arch="" host_state="" arch_state="" os_name="" os_version=""
  local runtime_line="" runtime_list="" booted_list="" udid="" udid_state=""
  local lock_state="" foliate_state="" identifier_state=""
  local version="" target_state="" installed_targets="" device_class=""

  host=$(uname -s 2>/dev/null || true)
  arch=$(uname -m 2>/dev/null || true)
  host_state=""
  if [[ $host == Darwin ]]; then
    host_state=present
  fi
  native_require_value "macOS (Darwin) host" "$host_state"
  arch_state=""
  if [[ $arch == arm64 || $arch == aarch64 ]]; then
    arch_state=present
  fi
  native_require_value "Apple Silicon (arm64) host" "$arch_state"

  native_require_command xcodebuild
  if command -v xcodebuild >/dev/null 2>&1; then
    if version=$(xcodebuild -version 2>&1); then
      native_set_tool "Xcode" "${version%%$'\n'*}"
      native_add_command "xcodebuild -version"
    else
      native_require_value "Xcode licence acceptance and first launch" ""
    fi
  else
    native_require_value "Xcode licence acceptance and first launch" ""
  fi

  native_require_command xcodegen
  if command -v xcodegen >/dev/null 2>&1; then
    version=$(xcodegen --version 2>/dev/null || true)
    if [[ -n $version ]]; then
      native_set_tool "XcodeGen" "${version%%$'\n'*}"
      native_add_command "xcodegen --version"
    fi
  fi

  native_require_command pod
  if command -v pod >/dev/null 2>&1; then
    version=$(pod --version 2>/dev/null || true)
    if [[ -n $version ]]; then
      native_set_tool "CocoaPods" "${version%%$'\n'*}"
      native_add_command "pod --version"
    fi
  fi

  native_require_command xcrun
  if command -v xcrun >/dev/null 2>&1; then
    runtime_list=$(xcrun simctl list runtimes 2>/dev/null || true)
    native_add_command "xcrun simctl list runtimes"
    while IFS= read -r version; do
      if [[ $version == *"iOS "* ]]; then
        runtime_line=$version
        break
      fi
    done <<<"$runtime_list"
  fi
  native_require_value "iOS simulator runtime" "$runtime_line"
  if [[ -n $runtime_line ]]; then
    native_set_tool "iOS simulator runtime" "$runtime_line"
  fi

  native_require_command rustup
  target_state=""
  if command -v rustup >/dev/null 2>&1; then
    version=$(rustup --version 2>/dev/null || true)
    if [[ -n $version ]]; then
      native_set_tool "rustup" "${version%%$'\n'*}"
    fi
    native_add_command "rustup --version"
    installed_targets=$(rustup target list --installed 2>/dev/null || true)
    native_add_command "rustup target list --installed"
    while IFS= read -r version; do
      if [[ $version == "$IOS_RUST_TARGET" ]]; then
        target_state=present
        break
      fi
    done <<<"$installed_targets"
  fi
  native_require_value "Rust target $IOS_RUST_TARGET" "$target_state"

  native_require_command npm
  if (( require_local_cli == 1 )); then
    ios_check_local_cli
  fi

  udid=${MINIMA_IOS_UDID:-}
  udid_state=""
  if [[ $udid =~ $IOS_UDID_PATTERN ]]; then
    if command -v xcrun >/dev/null 2>&1; then
      booted_list=$(xcrun simctl list devices booted 2>/dev/null || true)
      native_add_command "xcrun simctl list devices booted"
      if [[ $booted_list == *"$udid"* ]]; then
        udid_state=$udid
      fi
    fi
  else
    udid=""
  fi
  native_require_value "booted simulator UDID (MINIMA_IOS_UDID)" "$udid_state"
  if [[ -n $udid_state ]]; then
    IOS_SELECTED_UDID=$udid_state
    native_set_tool "simulator selection" "explicit booted UDID (redacted)"
  fi

  lock_state=""
  if [[ -f package-lock.json ]]; then
    lock_state=present
  fi
  native_require_value "package-lock.json" "$lock_state"
  lock_state=""
  if [[ -f src-tauri/Cargo.lock ]]; then
    lock_state=present
  fi
  native_require_value "src-tauri/Cargo.lock" "$lock_state"

  foliate_state=""
  if [[ -n ${MINIMA_FOLIATE_SOURCE:-} && -f ${MINIMA_FOLIATE_SOURCE} && -r ${MINIMA_FOLIATE_SOURCE} ]]; then
    foliate_state=present
  fi
  native_require_value "explicit Foliate archive (MINIMA_FOLIATE_SOURCE)" "$foliate_state"

  identifier_state=""
  if [[ -f src-tauri/tauri.conf.json ]]; then
    if node -e '
const fs=require("node:fs");
const config=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
process.exit(config.identifier===process.argv[2]?0:1);
' src-tauri/tauri.conf.json "$IOS_APP_ID" >/dev/null 2>&1; then
      identifier_state=present
    fi
  fi
  native_require_value "application identifier $IOS_APP_ID" "$identifier_state"

  os_name="unknown: host not observed"
  if [[ -n $host ]]; then
    if [[ $host == Darwin ]]; then
      os_name="macOS"
    else
      os_name=$host
    fi
  fi
  os_version="unknown: host version not observed"
  if [[ $host == Darwin ]]; then
    if command -v sw_vers >/dev/null 2>&1; then
      version=$(sw_vers -productVersion 2>/dev/null || true)
      if [[ -n $version ]]; then
        os_version=$version
      else
        os_version="unknown: sw_vers produced no version"
      fi
    else
      os_version="unknown: sw_vers unavailable"
    fi
  elif [[ -n $host ]]; then
    version=$(uname -r 2>/dev/null || true)
    if [[ -n $version ]]; then
      os_version=$version
    fi
  fi
  device_class="unknown: no booted simulator UDID observed"
  if [[ $host == Darwin && -n $udid_state ]]; then
    device_class="iOS simulator"
  fi
  native_set_runtime \
    "$os_name" \
    "$os_version" \
    "${arch:-unknown: uname unavailable}" \
    "$device_class" \
    "unknown: the simulator WebView version is observed during the manual smoke"
  if [[ $host == Darwin ]]; then
    native_set_runner "local:macOS simulator host (UDID redacted)"
  elif [[ -n $host ]]; then
    native_set_runner "unknown: $host host (requires macOS with Xcode)"
  else
    native_set_runner "unknown: host not observed"
  fi
}

ios_finish_blocked() {
  local require_local_cli=${1:-1}
  local prerequisite="macOS Apple Silicon host with Xcode and its licence accepted, XcodeGen, CocoaPods, an iOS simulator runtime, the $IOS_RUST_TARGET Rust target, both tracked lockfiles, an explicit Foliate archive and a booted simulator UDID"
  if (( require_local_cli == 1 )); then
    prerequisite="macOS Apple Silicon host with Xcode and its licence accepted, XcodeGen, CocoaPods, an iOS simulator runtime, the $IOS_RUST_TARGET Rust target, the local locked Tauri CLI, both tracked lockfiles, an explicit Foliate archive and a booted simulator UDID"
  fi
  native_block "$prerequisite" IOS PLAT AC-01 G1
  native_finish
}

ios_require_readiness() {
  local require_local_cli=${1:-1}
  ios_record_inputs
  ios_collect_host_facts "$require_local_cli"
  if [[ -n ${NATIVE_MISSING_TOOLS[*]+x} ]]; then
    ios_finish_blocked "$require_local_cli"
  fi
}

ios_preflight() {
  ios_require_readiness
  native_action_complete
  native_finish
}

ios_generate() {
  # A clean worktree may have no node_modules; locks plus the explicit archive
  # are the only inputs before `npm ci` installs and validates the local CLI.
  ios_require_readiness 0
  export MINIMA_FOLIATE_SOURCE
  native_set_generation "$IOS_INIT_COMMAND"
  ios_run "MINIMA_FOLIATE_SOURCE=<archive> npm ci" npm ci
  ios_require_local_cli_after_install
  ios_run "$IOS_INIT_COMMAND" npm run tauri -- ios init --ci --skip-targets-install
  if [[ ! -d $IOS_PROJECT || ! -f $IOS_SCHEME ]]; then
    native_fail "ios init did not produce $IOS_PROJECT with the minima_iOS scheme"
    native_finish
  fi
  native_action_complete
  native_finish
}

ios_require_app() {
  if [[ ! -d $IOS_APP ]]; then
    native_require_value "built simulator app" ""
    native_block "built simulator app (run the build action)" IOS PLAT AC-01 G1
    native_finish
  fi
}

# The source configuration describes intent; this checks the artifact that is
# about to be installed or launched. A missing plutil, unreadable plist or
# failed extraction is an unverifiable prerequisite (blocked); a different
# identifier is a reached failure. Either way no simctl mutation follows.
ios_verify_app_bundle() {
  local bundle_id=""
  native_require_command plutil
  if ! command -v plutil >/dev/null 2>&1; then
    native_require_value "verified .app CFBundleIdentifier (plutil)" ""
    native_block "plutil to verify $IOS_INFO_PLIST" IOS PLAT AC-01 G1
    native_finish
  fi
  if [[ ! -f $IOS_INFO_PLIST ]]; then
    native_require_value "built simulator app Info.plist" ""
    native_block "built simulator app Info.plist" IOS PLAT AC-01 G1
    native_finish
  fi
  native_add_command "plutil -extract CFBundleIdentifier raw -o - $IOS_INFO_PLIST"
  if ! bundle_id=$(plutil -extract CFBundleIdentifier raw -o - "$IOS_INFO_PLIST" 2>/dev/null); then
    native_require_value "verified .app CFBundleIdentifier (plutil)" ""
    native_block "readable .app CFBundleIdentifier via plutil" IOS PLAT AC-01 G1
    native_finish
  fi
  if [[ -z $bundle_id ]]; then
    native_require_value "verified .app CFBundleIdentifier (plutil)" ""
    native_block "non-empty .app CFBundleIdentifier via plutil" IOS PLAT AC-01 G1
    native_finish
  fi
  if [[ $bundle_id != "$IOS_APP_ID" ]]; then
    native_fail "simulator app CFBundleIdentifier '$bundle_id' is not $IOS_APP_ID"
    native_finish
  fi
}

ios_build() {
  ios_require_readiness
  if [[ ! -d $IOS_PROJECT || ! -f $IOS_SCHEME ]]; then
    native_require_value "generated iOS project with the minima_iOS scheme" ""
    native_block "generated iOS project with the minima_iOS scheme (run the generate action)" IOS PLAT AC-01 G1
    native_finish
  fi
  ios_run "$IOS_BUILD_COMMAND" npm run tauri -- ios build --debug --target aarch64-sim --no-sign --ci -- --locked
  if [[ ! -d $IOS_APP ]]; then
    native_fail "ios build did not produce $IOS_APP"
    native_finish
  fi
  # The .app is a directory, so this lane cannot claim a package digest. The
  # operator owns the archive/digest; until it is recorded the build observation
  # stays pending rather than passing.
  if (( NATIVE_ENABLED == 1 )); then
    native_mark_step build pending
  fi
  printf 'build observation pending: the .app package archive and SHA-256 are operator-owned; no build pass is claimed\n' >>"$NATIVE_LOG"
  native_action_complete
  native_finish
}

ios_install() {
  local udid=${MINIMA_IOS_UDID:-}
  ios_require_readiness
  ios_require_app
  ios_verify_app_bundle
  ios_run "xcrun simctl install <UDID> $IOS_APP" xcrun simctl install "$udid" "$IOS_APP"
  if (( NATIVE_ENABLED == 1 )); then
    native_mark_step install pass
  fi
  native_action_complete
  native_finish
}

ios_launch() {
  local udid=${MINIMA_IOS_UDID:-}
  ios_require_readiness
  ios_require_app
  ios_verify_app_bundle
  ios_run "xcrun simctl launch <UDID> $IOS_APP_ID" xcrun simctl launch "$udid" "$IOS_APP_ID"
  if (( NATIVE_ENABLED == 1 )); then
    native_mark_step launch pass
  fi
  native_action_complete
  native_finish
}

main() {
  if [[ $# -ne 2 ]]; then
    native_invoke_error "ios lane expects an action and an output directory"
  fi
  local action=$1
  local outdir=$2
  local commit=${MINIMA_NATIVE_COMMIT:-}
  native_parse_args ios "$action" "$outdir" "$commit"
  native_init
  ios_enable_native
  case $action in
    preflight) ios_preflight ;;
    generate) ios_generate ;;
    build) ios_build ;;
    install) ios_install ;;
    launch) ios_launch ;;
    *) native_invoke_error "ios lane: unsupported action: $action" ;;
  esac
}

main "$@"
