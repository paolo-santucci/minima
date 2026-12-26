#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# The CAPTURE_CMD of capture_ios.sh and capture_android.sh: puts the sample library where the
# freshly installed application keeps its own, then runs the flow. Receives DEVICE_ID, LOCALE,
# SHOTS_DIR and APP_ID.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
debug="$here/../raw/_debug"

seed() {
  local database="$SHOTS_DIR/minima.sqlite3" data
  python3 "$here/seed.py" "$LOCALE" "$database"
  if [[ $DEVICE_ID == emulator-* ]]; then
    adb -s "$DEVICE_ID" shell am force-stop "$APP_ID"
    adb -s "$DEVICE_ID" push "$database" /data/local/tmp/minima.sqlite3 >/dev/null
    adb -s "$DEVICE_ID" shell chmod 644 /data/local/tmp/minima.sqlite3
    adb -s "$DEVICE_ID" shell run-as "$APP_ID" sh -c "'rm -rf app_webview minima.sqlite3*; cp /data/local/tmp/minima.sqlite3 minima.sqlite3'"
  else
    xcrun simctl terminate "$DEVICE_ID" "$APP_ID" 2>/dev/null || true
    data="$(xcrun simctl get_app_container "$DEVICE_ID" "$APP_ID" data)"
    rm -rf "$data/Library/Application Support/$APP_ID" "$data/Library/WebKit"
    mkdir -p "$data/Library/Application Support/$APP_ID"
    cp "$database" "$data/Library/Application Support/$APP_ID/"
  fi
  rm "$database"
}

for attempt in 1 2; do
  seed
  output="$(mktemp -d)"
  if (cd "$SHOTS_DIR" && maestro --device "$DEVICE_ID" test --test-output-dir "$output" --debug-output "$output" \
      -e APP_ID="$APP_ID" "$here/flow.yaml"); then
    # Where a version of Maestro leaves its screenshots differs: the current folder or the output folder.
    find "$output" -name 'shot_*.png' -exec cp {} "$SHOTS_DIR/" \;
    exit 0
  fi
  name="$(date +%H%M%S)-$DEVICE_ID-$LOCALE-$attempt"
  mkdir -p "$debug/$name"
  cp -R "$output/." "$debug/$name/"
  maestro --device "$DEVICE_ID" hierarchy > "$debug/$name/hierarchy.json" || true
  if [[ $DEVICE_ID == emulator-* ]]; then
    adb -s "$DEVICE_ID" logcat -d -t 4000 > "$debug/$name/logcat.txt"
    adb -s "$DEVICE_ID" exec-out screencap -p > "$debug/$name/last.png"
  else
    xcrun simctl io "$DEVICE_ID" screenshot "$debug/$name/last.png"
  fi
  find "$SHOTS_DIR" -name '*.png' -exec mv {} "$debug/$name/" \;
done
exit 1
