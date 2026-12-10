#!/usr/bin/env bash
set -euo pipefail

if [[ $(uname -m) != x86_64 ]]; then
    echo "This Android environment requires Linux x86_64." >&2
    exit 1
fi

: "${ANDROID_HOME:?ANDROID_HOME is required}"
: "${ANDROID_AVD_HOME:?ANDROID_AVD_HOME is required}"
: "${NDK_HOME:?NDK_HOME is required}"
sdk_api=36
build_tools=36.0.0
ndk_version="${NDK_HOME##*/}"
system_image="system-images;android-${sdk_api};google_apis;x86_64"
avd=minima-api-36
tools_version=11076708
sdkmanager="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
avdmanager="$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"

mkdir -p "$ANDROID_HOME" "$ANDROID_AVD_HOME"
if [[ ! -x "$sdkmanager" ]]; then
    echo "Android SDK is subject to Google's terms: https://developer.android.com/studio/terms"
    read -r -p "Download Android command-line tools under these terms? [y/N] " answer
    [[ "$answer" == y || "$answer" == Y ]] || exit 1
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    curl --proto '=https' --tlsv1.2 -fSL --retry 3 \
        "https://dl.google.com/android/repository/commandlinetools-linux-${tools_version}_latest.zip" \
        -o "$tmp/tools.zip"
    unzip -q "$tmp/tools.zip" -d "$tmp"
    mkdir -p "$ANDROID_HOME/cmdline-tools"
    mv "$tmp/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
fi

"$sdkmanager" --sdk_root="$ANDROID_HOME" --licenses
"$sdkmanager" --sdk_root="$ANDROID_HOME" --install \
    "platform-tools" "platforms;android-$sdk_api" "build-tools;$build_tools" \
    "ndk;$ndk_version" "emulator" "$system_image"

if ! "$avdmanager" list avd -c | grep -Fxq "$avd"; then
    printf 'no\n' | "$avdmanager" create avd --name "$avd" --package "$system_image"
fi
echo "Android environment ready. Start the AVD with minima-emulator."
