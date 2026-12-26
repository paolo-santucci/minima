#!/usr/bin/env bash
# Cattura gli screenshot sui simulatori iOS (macOS con Xcode; in CI o in locale).
# Variabili richieste: APP_PATH (.app per simulatore), APP_ID (bundle id)
# Facoltative: TARGETS, LOCALES, FLOW, OUT, CAPTURE_CMD
#   CAPTURE_CMD sostituisce Maestro: riceve DEVICE_ID, LOCALE, SHOTS_DIR e deve scrivervi shot_<id schermata>.png
set -euo pipefail
: "${APP_PATH:?percorso del .app per simulatore}" "${APP_ID:?bundle id}"
TARGETS="${TARGETS:-iphone-6.9 ipad-13}"
LOCALES="${LOCALES:-it-IT}"
FLOW="${FLOW:-store-assets/capture/flow.yaml}"
OUT="${OUT:-store-assets/raw}"
UDID=""
cleanup() { [ -z "$UDID" ] || xcrun simctl delete "$UDID" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# Nomi in ordine di preferenza: tutti producono una misura accettata per quel display.
candidates() {
  case "$1" in
    iphone-6.9) echo "iPhone 18 Pro Max|iPhone 17 Pro Max|iPhone 16 Pro Max|iPhone 16 Plus" ;;
    iphone-6.3) echo "iPhone 18 Pro|iPhone 17 Pro|iPhone 17|iPhone 16 Pro" ;;
    ipad-13)    echo "iPad Pro 13-inch (M5)|iPad Pro 13-inch (M4)|iPad Air 13-inch (M4)|iPad Air 13-inch (M3)" ;;
    *) echo "Target iOS non automatizzato: $1" >&2; return 1 ;;
  esac
}

# Crea un simulatore nuovo e pulito: non tocca quelli gia' presenti sul Mac.
create_sim() {
  python3 - "$1" <<'PY'
import json, subprocess, sys
names = sys.argv[1].split("|")
sim = lambda *a: subprocess.run(["xcrun", "simctl", *a], check=True, capture_output=True, text=True).stdout
types = {t["name"]: t["identifier"] for t in json.loads(sim("list", "devicetypes", "-j"))["devicetypes"]}
rts = [r for r in json.loads(sim("list", "runtimes", "-j"))["runtimes"] if r.get("isAvailable") and "iOS" in r["name"]]
rts.sort(key=lambda r: [int(x) for x in r["version"].split(".")], reverse=True)
for n in names:
    for r in rts:
        ok = {t["identifier"] for t in r.get("supportedDeviceTypes", [])}
        if n in types and (not ok or types[n] in ok):
            print(sim("create", "store-assets", types[n], r["identifier"]).strip())
            print(f"Simulatore: {n}, {r['name']}", file=sys.stderr)
            sys.exit()
sys.exit("Nessun simulatore adatto tra: " + ", ".join(names))
PY
}

failed=0
for target in $TARGETS; do
  names="$(candidates "$target")"
  UDID="$(create_sim "$names")"
  xcrun simctl bootstatus "$UDID" -b >/dev/null
  for locale in $LOCALES; do
    xcrun simctl spawn "$UDID" defaults write "Apple Global Domain" AppleLanguages -array "$locale"
    xcrun simctl spawn "$UDID" defaults write "Apple Global Domain" AppleLocale -string "${locale//-/_}"
    xcrun simctl shutdown "$UDID"
    xcrun simctl bootstatus "$UDID" -b >/dev/null
    xcrun simctl ui "$UDID" appearance "${APPEARANCE:-light}"
    xcrun simctl status_bar "$UDID" override --time "9:41" --batteryState charged --batteryLevel 100 \
      --dataNetwork wifi --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 --operatorName ""
    xcrun simctl uninstall "$UDID" "$APP_ID" 2>/dev/null || true
    xcrun simctl install "$UDID" "$APP_PATH"
    source "$(dirname "$0")/capture_common.sh"
    DEVICE_ID="$UDID" LOCALE="$locale" run_capture "$OUT/$target/$locale" || failed=1
  done
  cleanup; UDID=""
done
exit "$failed"
