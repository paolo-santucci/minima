#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# device-preview/android.sh — called by the Device preview workflow with
# `build`, then (emulator running, ANDROID_SERIAL set) with `install`. It
# only runs the committed lane adapter, one output directory per stage.
set -euo pipefail

MINIMA_NATIVE_COMMIT=$(git rev-parse HEAD)
export MINIMA_NATIVE_COMMIT

lane() {
    mkdir -p "$DEVICE_PREVIEW_OUT/lane/$1"
    bash scripts/native/android.sh "$1" "$DEVICE_PREVIEW_OUT/lane/$1"
}

case "${1:-}" in
    build)
        # The emulator drops adb while Maestro starts the app and its own server:
        # give the guest more memory than the image's default. It starts after this.
        sed -i -e '/^hw\.ramSize *=/d' -e '$ahw.ramSize=4096' "$HOME"/.android/avd/*.avd/config.ini
        lane generate
        lane build
        ;;
    install)
        export MINIMA_ANDROID_SERIAL="$ANDROID_SERIAL"
        lane install
        lane launch
        ;;
    *) echo "usage: $0 build|install" >&2; exit 2 ;;
esac
