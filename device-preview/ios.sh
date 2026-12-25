#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# device-preview/ios.sh — called by the Device preview workflow with
# `build`, then (simulator booted, DEVICE_PREVIEW_UDID set) with `install`. It
# only runs the committed lane adapter, one output directory per stage.
set -euo pipefail

MINIMA_NATIVE_COMMIT=$(git rev-parse HEAD)
export MINIMA_NATIVE_COMMIT

lane() {
    mkdir -p "$DEVICE_PREVIEW_OUT/lane/$1"
    bash scripts/native/ios.sh "$1" "$DEVICE_PREVIEW_OUT/lane/$1"
}

case "${1:-}" in
    build)
        lane generate
        lane build
        ;;
    install)
        export MINIMA_IOS_UDID="$DEVICE_PREVIEW_UDID"
        lane install
        lane launch
        ;;
    *) echo "usage: $0 build|install" >&2; exit 2 ;;
esac
