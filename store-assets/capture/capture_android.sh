#!/usr/bin/env bash
# Cattura gli screenshot su un emulatore Android gia' avviato (in CI o in locale).
# Variabili richieste: APP_PATH (.apk che include l'architettura dell'emulatore), APP_ID (application id)
# Facoltative: TARGETS, LOCALES, FLOW, OUT, CAPTURE_CMD, DEVICE_ID (vedi capture_ios.sh)
set -euo pipefail
: "${APP_PATH:?percorso del file apk}" "${APP_ID:?application id}"
TARGETS="${TARGETS:-phone tablet-7 tablet-10}"
LOCALES="${LOCALES:-it-IT}"
FLOW="${FLOW:-store-assets/capture/flow.yaml}"
OUT="${OUT:-store-assets/raw}"
DEVICE_ID="${DEVICE_ID:-}"
if [ -z "$DEVICE_ID" ]; then
  DEVICE_ID="$(adb devices | awk '$2=="device" && $1 ~ /^emulator-/ {print $1; exit}')"
fi
[ -n "$DEVICE_ID" ] || { echo "Nessun emulatore attivo" >&2; exit 1; }
ADB() { adb -s "$DEVICE_ID" "$@"; }
demo() { ADB shell am broadcast -a com.android.systemui.demo -e command "$@" >/dev/null; }
restore() {
  ADB shell am broadcast -a com.android.systemui.demo -e command exit >/dev/null 2>&1 || true
  ADB shell wm size reset || true; ADB shell wm density reset || true
}
trap restore EXIT

# misura e densita': sw411dp (telefono), sw600dp (7"), sw800dp (10")
screen() {
  case "$1" in
    phone)     echo "1080x2400 420" ;;
    tablet-7)  echo "1440x2560 384" ;;
    tablet-10) echo "1440x2560 288" ;;
    *) echo "Target Android sconosciuto: $1" >&2; return 1 ;;
  esac
}

ADB wait-for-device
ADB shell cmd overlay enable com.android.internal.systemui.navbar.gestural >/dev/null 2>&1 || true
# A camera hole, as real phones have: the WebView of this image tells the page the height of the status
# bar only when the display has a cutout, and without it the page draws under the clock.
ADB shell cmd overlay enable com.android.internal.display.cutout.emulation.hole || true
ADB shell cmd overlay list | grep cutout || true
# The slow emulator's launcher can stop responding, and its dialog would cover the application.
ADB shell settings put global hide_error_dialogs 1
ADB shell cmd uimode night "$([ "${APPEARANCE:-light}" = dark ] && echo yes || echo no)" >/dev/null
settle() { bash "$(dirname "$0")/wait_android.sh"; }
settle
failed=0
for target in $TARGETS; do
  geometry="$(screen "$target")"
  read -r size density <<<"$geometry"
  ADB shell wm size "$size"; ADB shell wm density "$density"; sleep 4; settle
  for locale in $LOCALES; do
    ADB uninstall "$APP_ID" >/dev/null 2>&1 || true
    ADB install -r -g "$APP_PATH" >/dev/null || { settle; ADB install -r -g "$APP_PATH" >/dev/null; }
    ADB shell cmd locale set-app-locales "$APP_ID" --user 0 --locales "$locale"   # richiede API 33 o successiva
    ADB shell settings put global sysui_demo_allowed 1
    demo enter; demo clock -e hhmm 0941; demo battery -e level 100 -e plugged false
    demo network -e wifi show -e level 4 -e fully true; demo network -e mobile hide; demo notifications -e visible false
    source "$(dirname "$0")/capture_common.sh"
    LOCALE="$locale" run_capture "$OUT/$target/$locale" || failed=1
  done
done
exit "$failed"
