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

case "${1:-}" in
    build)
        lane generate
        lane build
        ;;
    install)
        lane install
        lane launch
        ;;
    *) echo "usage: $0 build|install" >&2; exit 2 ;;
esac
