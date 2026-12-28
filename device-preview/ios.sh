#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# device-preview/ios.sh — called by the Device preview workflow with
# `build`, then with `install`; the simulator is booted for both, because every
# stage of the lane adapter requires its UDID. One output directory per stage.
set -euo pipefail

MINIMA_NATIVE_COMMIT=$(git rev-parse HEAD)
export MINIMA_NATIVE_COMMIT
export MINIMA_IOS_UDID="$DEVICE_PREVIEW_UDID"

lane() {
    mkdir -p "$DEVICE_PREVIEW_OUT/lane/$1"
    bash scripts/native/ios.sh "$1" "$DEVICE_PREVIEW_OUT/lane/$1"
}

# What a flow can open or choose in the Files sheet: the smoke EPUB and a
# vault folder, Reading, with a folder Books, both in On My iPhone. That storage exists once Files has
# run; a flow that needs neither works without them.
provide_files() {
    local storage
    xcrun simctl launch "$DEVICE_PREVIEW_UDID" com.apple.DocumentsApp || true
    sleep 10
    storage=$(xcrun simctl get_app_container "$DEVICE_PREVIEW_UDID" com.apple.DocumentsApp groups |
        awk '$1 == "group.com.apple.FileProvider.LocalStorage" { print $2 }') || true
    if [[ -z $storage ]]; then
        echo "device-preview: no local Files storage; the flow gets no files" >&2
        return 0
    fi
    mkdir -p "$storage/File Provider Storage/Reading/Books"
    cp tests/fixtures/native-smoke/minima-smoke.epub tests/fixtures/selection/minima-long.epub "$storage/File Provider Storage/"
    xcrun simctl terminate "$DEVICE_PREVIEW_UDID" com.apple.DocumentsApp || true
}

case "${1:-}" in
    build)
        lane generate
        lane build
        ;;
    install)
        provide_files
        lane install
        lane launch
        ;;
    *) echo "usage: $0 build|install" >&2; exit 2 ;;
esac
