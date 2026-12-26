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

# What a flow can open or choose in the system pickers: the smoke EPUB in
# Download and a vault folder, Documents/Reading, that has a folder Books.
provide_files() {
    local attempt
    # Shared storage is mounted a little after the emulator says it has booted,
    # and until it settles a folder can be made where a file is still refused.
    for attempt in {1..30}; do
        adb -s "$ANDROID_SERIAL" shell mkdir -p /sdcard/Download /sdcard/Documents/Reading/Books \
            && adb -s "$ANDROID_SERIAL" push tests/fixtures/native-smoke/minima-smoke.epub /sdcard/Download/ \
            && return 0
        sleep 2
    done
    return 1
}

case "${1:-}" in
    build)
        lane generate
        lane build
        ;;
    install)
        export MINIMA_ANDROID_SERIAL="$ANDROID_SERIAL"
        lane install
        provide_files
        lane launch
        # The flow starts the app afresh. Stopping it here, with time for adb to
        # come back, spares the flow a connection lost at its first step.
        adb -s "$ANDROID_SERIAL" shell am force-stop io.github.paolosantucci.minima || true
        sleep 5
        adb -s "$ANDROID_SERIAL" wait-for-device
        ;;
    *) echo "usage: $0 build|install" >&2; exit 2 ;;
esac
