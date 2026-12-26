#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Waits until the emulator can install an application: the first boot of a new image can restart
# the system once after it reports that it has booted.
set -uo pipefail
ready=0
for _ in $(seq 60); do
  if adb shell pm path android 2>/dev/null | grep -q '^package:' && adb shell service check activity | grep -q ': found'; then
    ready=$((ready + 1))
  else
    ready=0
  fi
  if ((ready >= 5)); then
    adb shell dumpsys package com.google.android.webview | grep -m1 versionName
    exit 0
  fi
  sleep 5
done
echo 'The emulator never became ready' >&2
exit 1
