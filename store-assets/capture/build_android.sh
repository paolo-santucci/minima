#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Emulator build for the store screenshots: leaves store-assets/capture/app.apk.
# The steps are those of store-release.yml, for x86_64 and debuggable.
set -euo pipefail
source store-assets/capture/foliate.sh
log="${RUNNER_TEMP:-/tmp}/sdkmanager.log"
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --install 'platforms;android-37.0' \
  'build-tools;36.0.0' 'ndk;29.0.14206865' > "$log" < /dev/null || { tail -c 4000 "$log"; exit 1; }
export NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"
rustup target add x86_64-linux-android
npm ci
node_modules/.bin/tauri android init --ci --skip-targets-install
main=src-tauri/gen/android/app/src/main
bash -c 'source scripts/native/android.sh && merge_android_intent_filter "$@"' merge \
  "$main/AndroidManifest.xml" src-tauri/mobile/android-intent-filter.xml
package="$main/java/${APP_ID//.//}"
test -f "$package/MainActivity.kt"
cp -R src-tauri/mobile/kotlin/. "$package/"
cp src-tauri/mobile/release.pro src-tauri/gen/android/app/
cp -R src-tauri/icons/android/. "$main/res/"
rm -f "$main/res/drawable/ic_launcher_background.xml" "$main/res/drawable-v24/ic_launcher_foreground.xml"
# Maven Central sometimes answers a shared runner with 429: what was downloaded stays, so try again.
for pause in 60 120 0; do
  node_modules/.bin/tauri android build --ci --debug --target x86_64 --apk -- --locked && break
  (( pause > 0 )) || exit 1
  sleep "$pause"
done
cp src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk store-assets/capture/app.apk
