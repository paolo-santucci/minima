#!/usr/bin/env bash
set -euo pipefail
if ! command -v emulator >/dev/null; then
    echo "Run minima-setup-android first." >&2
    exit 1
fi
if [[ ! -r /dev/kvm || ! -w /dev/kvm ]]; then
    echo "KVM is unavailable. Pass --device=/dev/kvm and the host KVM group to the container." >&2
    exit 1
fi
emulator -accel-check
exec emulator -avd minima-api-36 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot "$@"
