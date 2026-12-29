#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# Android native lane for the minima smoke procedure.
#
# Usage:
#   scripts/native/android.sh <preflight|generate|build|install|launch> <output-directory>
#
# Explicit environment inputs (read-only detection; nothing is installed and no
# licence is accepted here):
#   ANDROID_SDK_ROOT / ANDROID_HOME   provisioned Android SDK
#   MINIMA_ANDROID_SERIAL             explicit disposable emulator serial
#   MINIMA_FOLIATE_SOURCE             absolute readable Foliate archive for npm ci
#   MINIMA_NATIVE_COMMIT              full 40-hex tested/source-assessed SHA
#
# The Tauri CLI is never resolved from PATH or a caller override: generation and
# build use exactly the checkout-local node_modules/.bin/tauri that npm ci
# installs from package-lock.json. Generation is allowed on a clean checkout and
# first runs `npm ci` with the explicit MINIMA_FOLIATE_SOURCE so the checked-in
# postinstall prepares Foliate. Build requires that prepared CLI, both tracked
# lockfiles and the explicit archive, and only marks the build step passed after
# the debug APK exists and its SHA-256 has been computed.
#
# Tauri CLI 2.13.0 forwards trailing runner arguments from cargo-mobile2 0.23.0
# to child cargo, so `-- --locked` reaches the child Cargo invocation. lockProof
# stays null until an actual target log and a negative-drift test prove that
# propagation. Missing prerequisites are blocked (exit 2) and no dependent
# action runs. Install/launch require a verified disposable x86_64 emulator
# (emulator-N serial, ro.kernel.qemu=1, x86_64 ABI, boot completed); physical or
# unrelated devices are rejected and no device data is erased. Persisted
# commands, logs and runtime facts redact the real serial and absolute local
# paths. This lane never creates a placeholder scaffold, dev-server URL, IPC
# command, SQL statement or desktop capability, and never widens Android
# permissions.

set -u

SCRIPT_DIR=$(cd -- "${BASH_SOURCE[0]%/*}" && pwd)
ROOT=$(cd -- "$SCRIPT_DIR/../.." && pwd)
# shellcheck source=scripts/native/lib.sh
# shellcheck disable=SC1091  # the path is resolved at runtime; -x cannot follow it here
source "$SCRIPT_DIR/lib.sh"

APP_ID=io.github.paolosantucci.minima
APP_ACTIVITY=io.github.paolosantucci.minima/.MainActivity
LOCAL_CLI_REL=node_modules/.bin/tauri
APK_REL=src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
SDK_PLATFORM=android-37.0
SDK_BUILD_TOOLS=36.0.0
SDK_NDK=29.0.13846066
RUST_TARGET=x86_64-linux-android
FIXTURE_REL=tests/fixtures/native-smoke/minima-smoke.epub
ANDROID_MANIFEST_REL=src-tauri/gen/android/app/src/main/AndroidManifest.xml
ANDROID_INTENT_FILTER_REL=src-tauri/mobile/android-intent-filter.xml
# Brand launcher icons, generated once from src-tauri/icons/android-icon.json
# (docs/development.md) and copied over the template's after `android init`.
ANDROID_ICONS_REL=src-tauri/icons/android
ANDROID_RES_REL=src-tauri/gen/android/app/src/main/res
# Reviewed Kotlin sources of the shell, copied into the generated package after
# `android init`. One named MainActivity.kt would replace the template's.
ANDROID_KOTLIN_REL=src-tauri/mobile/kotlin
ANDROID_PACKAGE_REL=src-tauri/gen/android/app/src/main/java/io/github/paolosantucci/minima
DEEP_LINK_SCHEME=minima
DEEP_LINK_HOSTS="oauth highlight"
DEVICE_LABEL="disposable x86_64 emulator (emulator-N, ro.kernel.qemu=1, sys.boot_completed=1)"

ANDROID_DEVICE_READY=0
ANDROID_DEVICE_VERSION="unknown: emulator version not observed"
ANDROID_DEVICE_ABI="unknown: emulator ABI not observed"
CAPTURED=""

usage() {
  printf 'usage: scripts/native/android.sh ' >&2
  printf '<preflight|generate|build|install|launch> <output-directory>\n' >&2
  exit 2
}

command_display() {
  local display
  display=$(printf '%q ' "$@")
  printf '%s' "${display% }"
}

redact_text() {
  local value=$1
  if [[ -n ${archive:-} ]]; then
    value=${value//"$archive"/<foliate-archive>}
  fi
  if [[ -n ${serial:-} ]]; then
    value=${value//"$serial"/<serial>}
  fi
  value=${value//"$ROOT"/<repo>}
  if [[ -n ${HOME:-} && $HOME != "/" ]]; then
    value=${value//"$HOME"/<home>}
  fi
  if [[ -n ${NATIVE_OUTDIR:-} ]]; then
    value=${value//"$NATIVE_OUTDIR"/<output>}
  fi
  printf '%s' "$value"
}

redact_command() {
  local display
  display=$(command_display "$@")
  redact_text "$display"
}

redact_log() {
  local -a expressions=()
  [[ -n ${archive:-} ]] && expressions+=(-e "s|$archive|<foliate-archive>|g")
  [[ -n ${serial:-} ]] && expressions+=(-e "s|$serial|<serial>|g")
  [[ -n $ROOT ]] && expressions+=(-e "s|$ROOT|<repo>|g")
  if [[ -n ${HOME:-} && $HOME != "/" ]]; then
    expressions+=(-e "s|$HOME|<home>|g")
  fi
  if [[ -n ${NATIVE_OUTDIR:-} ]]; then
    expressions+=(-e "s|$NATIVE_OUTDIR|<output>|g")
  fi
  if (( ${#expressions[@]} > 0 )); then
    if command -v sed >/dev/null 2>&1; then
      sed "${expressions[@]}"
    else
      printf '[log redaction unavailable; output suppressed]\n'
    fi
  else
    cat
  fi
}

resolve_tool() {
  local name=$1 fallback=${2:-} found
  found=$(command -v "$name" 2>/dev/null || true)
  if [[ -z $found && -n $fallback && -x $fallback ]]; then
    found=$fallback
  fi
  printf '%s' "$found"
}

sha256_of() {
  local output
  if command -v sha256sum >/dev/null 2>&1; then
    output=$(sha256sum "$1") || return 1
  elif command -v shasum >/dev/null 2>&1; then
    output=$(shasum -a 256 "$1") || return 1
  else
    return 1
  fi
  printf '%s' "${output%% *}"
}

record_version() {
  local name=$1 command=$2
  shift 2
  [[ -n $command ]] || return 0
  local output
  output=$("$command" "$@" 2>&1 || true)
  output=${output%%$'\n'*}
  [[ -n $output ]] || output="unknown: version probe produced no output"
  native_set_tool "$name" "$(redact_text "$output")"
}

# Runs one action with an explicit working directory ("-" keeps the caller's)
# so the resolved output directory and its log path are never reinterpreted.
run_action() {
  local dir=$1 display=$2
  shift 2
  if ! printf '+ %s\n' "$display" >>"$NATIVE_LOG"; then
    native_fail "cannot write the action log header; action not executed"
    native_finish
  fi
  local raw status
  raw=$(mktemp "$NATIVE_OUTDIR/.native-action.XXXXXX") || {
    native_fail "cannot stage the action log"
    native_finish
  }
  native_add_command "$display"
  if [[ $dir == - ]]; then
    "$@" >"$raw" 2>&1
  else
    ( cd "$dir" && "$@" ) >"$raw" 2>&1
  fi
  status=$?
  if ! redact_log <"$raw" >>"$NATIVE_LOG"; then
    rm -f "$raw"
    native_fail "cannot write the sanitized action log; action result not recorded"
    native_finish
  fi
  if ! CAPTURED=$(cat "$raw"); then
    rm -f "$raw"
    native_fail "cannot read the action output"
    native_finish
  fi
  rm -f "$raw"
  if (( status != 0 )); then
    native_fail "android $NATIVE_ACTION failed; see $(basename "$NATIVE_LOG")"
    native_finish
  fi
}

# Confirms the built APK declares the minima package itself. The filename and
# Gradle configuration are not evidence; only the trusted SDK build-tools aapt2
# output is accepted.
verify_apk_identity() {
  local aapt2=$1 apk=$2 output pattern="package: name='([^']+)'" package
  if [[ ! -x $aapt2 ]]; then
    native_fail "the trusted SDK build-tools aapt2 verifier is unavailable"
    native_finish
  fi
  if ! output=$("$aapt2" dump badging "$apk" 2>&1); then
    native_fail "aapt2 could not read the debug APK metadata"
    native_finish
  fi
  if [[ ! $output =~ $pattern ]]; then
    native_fail "aapt2 output does not declare a package name"
    native_finish
  fi
  package=${BASH_REMATCH[1]}
  if [[ $package != "$APP_ID" ]]; then
    native_fail "debug APK declares package '$package', expected $APP_ID"
    native_finish
  fi
}

# Merges the reviewed deep-link fragment into the generated app manifest.
#
# The generated project is untracked, so the filter is injected after
# `android init` instead of being committed. Idempotency is detected by the
# complete data elements (scheme minima with every host): a second merge, or a
# regenerate over an already merged manifest, leaves the file byte-identical.
# A manifest that registers the scheme without a host, or without all of them,
# is stale, from an older fragment; it is rejected (status 2) instead of
# silently appending a duplicate, capturing every minima:// link or losing some.
# The fragment is appended inside the last activity element; a manifest with no
# closing activity tag cannot host the filter and is reported as a failure.
merge_android_intent_filter() {
  local manifest=$1 fragment=$2 temp registration
  [[ -f $manifest && -f $fragment ]] || return 1
  registration=$(awk -v scheme="$DEEP_LINK_SCHEME" -v hosts="$DEEP_LINK_HOSTS" '
    BEGIN { wanted = split(hosts, names, " ") }
    /<data[^>]*>/ {
      element = $0
      if (element ~ ("android:scheme[[:space:]]*=[[:space:]]*\"" scheme "\"")) {
        registered = 1
        for (i = 1; i <= wanted; i++)
          if (element ~ ("android:host[[:space:]]*=[[:space:]]*\"" names[i] "\"")) found[names[i]] = 1
      }
    }
    END { print length(found) == wanted ? "complete" : registered ? "stale" : "absent" }
  ' "$manifest")
  case $registration in
    complete) return 0 ;;
    stale) return 2 ;;
  esac
  temp=$(mktemp "${manifest}.XXXXXX") || return 1
  if ! awk -v fragment="$fragment" '
    { lines[NR] = $0; if ($0 ~ /<\/activity>/) last = NR }
    END {
      if (last == 0) exit 3
      for (i = 1; i <= NR; i++) {
        if (i == last) {
          while ((getline line < fragment) > 0) print line
          close(fragment)
        }
        print lines[i]
      }
    }
  ' "$manifest" >"$temp"; then
    rm -f "$temp"
    return 1
  fi
  if ! mv -- "$temp" "$manifest"; then
    rm -f "$temp"
    return 1
  fi
  return 0
}

probe_device() {
  local adb=$1 serial=$2 qemu abi boot version
  ANDROID_DEVICE_READY=0
  ANDROID_DEVICE_VERSION="unknown: emulator version not observed"
  ANDROID_DEVICE_ABI="unknown: emulator ABI not observed"
  [[ -n $adb && -n $serial ]] || return 0
  [[ $serial =~ ^emulator-[0-9]+$ ]] || return 0
  qemu=$("$adb" -s "$serial" shell getprop ro.kernel.qemu 2>/dev/null) || return 0
  qemu=${qemu##*$'\n'}
  qemu=${qemu%$'\r'}
  [[ $qemu == 1 ]] || return 0
  abi=$("$adb" -s "$serial" shell getprop ro.product.cpu.abi 2>/dev/null) || return 0
  abi=${abi##*$'\n'}
  abi=${abi%$'\r'}
  [[ $abi == x86_64 ]] || return 0
  boot=$("$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null) || return 0
  boot=${boot##*$'\n'}
  boot=${boot%$'\r'}
  [[ $boot == 1 ]] || return 0
  version=$("$adb" -s "$serial" shell getprop ro.build.version.release 2>/dev/null) || return 0
  version=${version##*$'\n'}
  version=${version%$'\r'}
  ANDROID_DEVICE_VERSION=${version:-unknown: emulator version not observed}
  ANDROID_DEVICE_ABI=$abi
  ANDROID_DEVICE_READY=1
  return 0
}

validate_apk() {
  local apk=$ROOT/$APK_REL digest
  if [[ ! -s $apk ]]; then
    native_fail "debug APK is absent at $APK_REL; run the build action on a prepared host"
    native_finish
  fi
  digest=$(sha256_of "$apk" || true)
  if [[ -z $digest ]]; then
    native_fail "cannot compute the debug APK SHA-256 at $APK_REL"
    native_finish
  fi
  native_set_package "$APK_REL" "$digest"
  printf '%s' "$digest"
}

main() {
  [[ $# -eq 2 ]] || usage
  local action=$1 outdir=$2 commit
  commit=${MINIMA_NATIVE_COMMIT:-}
  if [[ -z $commit ]]; then
    printf 'android: MINIMA_NATIVE_COMMIT is required (full 40-hex tested SHA)\n' >&2
    exit 2
  fi
  native_parse_args android "$action" "$outdir" "$commit"
  native_init

  local sdk=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
  local serial=${MINIMA_ANDROID_SERIAL:-}
  local archive=${MINIMA_FOLIATE_SOURCE:-}
  local java_cmd adb_cmd emulator_cmd sdkmanager_cmd npm_cmd rustup_cmd local_cli
  local device_class="unknown: no verified disposable emulator observed"

  # Only a set JAVA_HOME contributes a fallback; an unset one must not become
  # /bin/java, which would report a host JDK as a satisfied prerequisite.
  java_cmd=$(resolve_tool java "${JAVA_HOME:+$JAVA_HOME/bin/java}")
  adb_cmd=$(resolve_tool adb "${sdk:+$sdk/platform-tools/adb}")
  emulator_cmd=$(resolve_tool emulator "${sdk:+$sdk/emulator/emulator}")
  sdkmanager_cmd=$(resolve_tool sdkmanager "${sdk:+$sdk/cmdline-tools/latest/bin/sdkmanager}")
  npm_cmd=$(resolve_tool npm)
  rustup_cmd=$(resolve_tool rustup)
  local_cli=$ROOT/$LOCAL_CLI_REL
  [[ -x $local_cli ]] || local_cli=""

  probe_device "$adb_cmd" "$serial"
  (( ANDROID_DEVICE_READY == 1 )) && device_class="disposable emulator (x86_64)"
  native_set_runtime Android "$ANDROID_DEVICE_VERSION" "$ANDROID_DEVICE_ABI" "$device_class" \
    "unknown: WebView version observed during manual smoke"

  native_require_value java "$java_cmd"
  native_require_value sdkmanager "$sdkmanager_cmd"
  native_require_value emulator "$emulator_cmd"
  native_require_value adb "$adb_cmd"
  native_require_value rustup "$rustup_cmd"
  native_require_value "ANDROID_SDK_ROOT or ANDROID_HOME" "$sdk"

  if [[ -n $sdk ]]; then
    [[ -d $sdk/platforms/$SDK_PLATFORM ]] ||
      native_require_value "Android SDK platform $SDK_PLATFORM" ""
    [[ -d $sdk/build-tools/$SDK_BUILD_TOOLS ]] ||
      native_require_value "Android SDK build-tools $SDK_BUILD_TOOLS" ""
    [[ -d $sdk/ndk/$SDK_NDK ]] ||
      native_require_value "Android SDK NDK $SDK_NDK" ""
    [[ -s $sdk/licenses/android-sdk-license ]] ||
      native_require_value "accepted Android SDK licences" ""
  fi

  if [[ $action == preflight || $action == install ]]; then
    if [[ -z $sdk || ! -x $sdk/build-tools/$SDK_BUILD_TOOLS/aapt2 ]]; then
      native_require_value "Android SDK build-tools $SDK_BUILD_TOOLS aapt2" ""
    fi
  fi

  [[ -f $ROOT/package-lock.json ]] || native_require_value package-lock.json ""
  [[ -f $ROOT/src-tauri/Cargo.lock ]] || native_require_value src-tauri/Cargo.lock ""

  local lock lock_sha fixture_sha="" archive_ok=0
  for lock in package-lock.json src-tauri/Cargo.lock; do
    [[ -f $ROOT/$lock ]] || continue
    lock_sha=$(sha256_of "$ROOT/$lock" || true)
    if [[ -n $lock_sha ]]; then
      native_add_input "$lock" "$lock_sha"
    else
      native_add_input "$lock" null
    fi
  done

  if [[ -r $ROOT/$FIXTURE_REL ]]; then
    fixture_sha=$(sha256_of "$ROOT/$FIXTURE_REL" || true)
  fi
  if [[ -n $fixture_sha ]]; then
    native_add_input "$FIXTURE_REL" "$fixture_sha"
    native_enable_native "$APP_ID" "$fixture_sha"
  else
    native_require_value "native smoke fixture" ""
  fi

  if [[ -n $archive && $archive == /* && -f $archive && -r $archive ]]; then
    archive_ok=1
  fi

  if [[ $action == preflight || $action == generate || $action == build ]]; then
    (( archive_ok == 1 )) ||
      native_require_value "MINIMA_FOLIATE_SOURCE (absolute readable archive)" ""
  fi
  if [[ $action == preflight || $action == generate ]]; then
    native_require_value npm "$npm_cmd"
  fi
  if [[ $action == build ]]; then
    native_require_value "local Tauri CLI (node_modules/.bin/tauri)" "$local_cli"
  elif [[ $action == preflight && -d $ROOT/node_modules && -z $local_cli ]]; then
    native_require_value "local Tauri CLI (node_modules/.bin/tauri)" ""
  fi

  if [[ $action == install || $action == launch ]]; then
    if [[ -z $serial ]]; then
      native_require_value "MINIMA_ANDROID_SERIAL (emulator-N)" ""
    elif (( ANDROID_DEVICE_READY == 0 )); then
      native_require_value "$DEVICE_LABEL" ""
    fi
  fi

  if [[ -n $rustup_cmd ]]; then
    local installed_targets
    if ! installed_targets=$("$rustup_cmd" target list --installed 2>/dev/null) ||
      ! grep -qx "$RUST_TARGET" <<<"$installed_targets"; then
      native_require_value "Rust target $RUST_TARGET" ""
    fi
  fi

  record_version java "$java_cmd" -version
  record_version adb "$adb_cmd" version
  record_version emulator "$emulator_cmd" -version
  record_version sdkmanager "$sdkmanager_cmd" --version
  record_version rustup "$rustup_cmd" --version
  if [[ -n $local_cli ]]; then
    record_version tauri-cli "$local_cli" --version
  else
    native_set_tool tauri-cli "absent: node_modules/.bin/tauri is installed by generate (npm ci)"
  fi

  if [[ ${#NATIVE_MISSING_TOOLS[@]} -gt 0 ]]; then
    local prerequisite="prepared Android host with JDK, Android SDK platform $SDK_PLATFORM, build-tools $SDK_BUILD_TOOLS, NDK $SDK_NDK, emulator, adb, accepted licences, tracked lockfiles and the native smoke fixture"
    case $action in
      preflight | generate)
        prerequisite+=", npm and an explicit MINIMA_FOLIATE_SOURCE archive"
        ;;
      build)
        prerequisite+=", an explicit MINIMA_FOLIATE_SOURCE archive and the npm ci-prepared local Tauri CLI"
        ;;
      install | launch)
        prerequisite+=", an explicit disposable x86_64 emulator"
        ;;
    esac
    native_block "$prerequisite" AND PLAT NFR G1
    native_finish
  fi

  native_add_command "source trace: tauri-cli 2.13.0 -> cargo-mobile2 0.23.0 forwards trailing runner arguments to child cargo; lockProof stays null until an actual target log and negative-drift proof exist"

  local display digest pid
  case $action in
    preflight)
      native_action_complete
      ;;
    generate)
      run_action "$ROOT" "MINIMA_FOLIATE_SOURCE=<foliate-archive> npm ci" \
        env MINIMA_FOLIATE_SOURCE="$archive" "$npm_cmd" ci
      if [[ ! -x $ROOT/$LOCAL_CLI_REL ]]; then
        native_fail "npm ci did not install the checkout-local Tauri CLI at $LOCAL_CLI_REL"
        native_finish
      fi
      local_cli=$ROOT/$LOCAL_CLI_REL
      record_version tauri-cli "$local_cli" --version
      display=$(redact_command "$local_cli" android init --ci --skip-targets-install)
      native_set_generation "$display"
      run_action "$ROOT" "$display" "$local_cli" android init --ci --skip-targets-install
      local merge_status=0
      merge_android_intent_filter \
        "$ROOT/$ANDROID_MANIFEST_REL" \
        "$ROOT/$ANDROID_INTENT_FILTER_REL" || merge_status=$?
      if (( merge_status == 2 )); then
        native_fail "a minima:// intent-filter without the hosts '$DEEP_LINK_HOSTS' is already present in $ANDROID_MANIFEST_REL; remove the generated Android project and rerun generate"
        native_finish
      fi
      if (( merge_status != 0 )); then
        native_fail "cannot merge $ANDROID_INTENT_FILTER_REL into the generated $ANDROID_MANIFEST_REL"
        native_finish
      fi
      native_add_command "merged $ANDROID_INTENT_FILTER_REL into $ANDROID_MANIFEST_REL"
      # A template that moved its activity would leave two of them; fail instead.
      if [[ ! -f $ROOT/$ANDROID_PACKAGE_REL/MainActivity.kt ]]; then
        native_fail "android init generated no MainActivity.kt in $ANDROID_PACKAGE_REL"
        native_finish
      fi
      run_action "$ROOT" "cp -R $ANDROID_KOTLIN_REL/. $ANDROID_PACKAGE_REL/" \
        cp -R "$ROOT/$ANDROID_KOTLIN_REL/." "$ROOT/$ANDROID_PACKAGE_REL/"
      run_action "$ROOT" "cp -R $ANDROID_ICONS_REL/. $ANDROID_RES_REL/" \
        cp -R "$ROOT/$ANDROID_ICONS_REL/." "$ROOT/$ANDROID_RES_REL/"
      # The template's vector layers (Tauri logo on green) are unused once the
      # adaptive icon points at the brand set.
      if ! rm -f -- "$ROOT/$ANDROID_RES_REL/drawable/ic_launcher_background.xml" \
        "$ROOT/$ANDROID_RES_REL/drawable-v24/ic_launcher_foreground.xml"; then
        native_fail "cannot remove the template launcher drawables from $ANDROID_RES_REL"
        native_finish
      fi
      native_action_complete
      ;;
    build)
      display=$(redact_command "$local_cli" android build --ci --debug --target x86_64 --apk -- --locked)
      native_set_generation "$display"
      run_action "$ROOT" "$display" "$local_cli" android build --ci --debug --target x86_64 --apk -- --locked
      validate_apk >/dev/null
      native_mark_step build pass
      native_action_complete
      ;;
    install)
      validate_apk >/dev/null
      verify_apk_identity "$sdk/build-tools/$SDK_BUILD_TOOLS/aapt2" "$ROOT/$APK_REL"
      display=$(redact_command "$adb_cmd" -s "$serial" install -r "$ROOT/$APK_REL")
      run_action - "$display" "$adb_cmd" -s "$serial" install -r "$ROOT/$APK_REL"
      native_mark_step install pass
      native_action_complete
      ;;
    launch)
      display=$(redact_command "$adb_cmd" -s "$serial" shell am start -W -n "$APP_ACTIVITY")
      run_action - "$display" "$adb_cmd" -s "$serial" shell am start -W -n "$APP_ACTIVITY"
      display=$(redact_command "$adb_cmd" -s "$serial" shell pidof "$APP_ID")
      run_action - "$display" "$adb_cmd" -s "$serial" shell pidof "$APP_ID"
      pid=${CAPTURED##*$'\n'}
      pid=${pid//$'\r'/}
      if [[ ! $pid =~ ^[0-9]+([[:space:]]+[0-9]+)*$ ]]; then
        native_fail "launch did not expose a $APP_ID process via pidof"
        native_finish
      fi
      native_mark_step launch pass
      native_action_complete
      ;;
  esac
  native_finish
}

# Sourced by scripts/native/android.test.mjs to exercise the merge in
# isolation; executing the file keeps the original single-entry behaviour.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
