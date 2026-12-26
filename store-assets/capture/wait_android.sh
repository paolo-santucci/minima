#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Waits until the emulator's system has run for half a minute without restarting: a new image can
# restart it after it reports that it has booted.
set -uo pipefail
stable=0
last=''
for _ in $(seq 90); do
  pid="$(adb shell pidof system_server 2>/dev/null | tr -d '\r')"
  if [[ -n $pid && $pid == "$last" ]] && adb shell service check package | grep -q ': found' \
    && adb shell service check uimode | grep -q ': found'; then
    stable=$((stable + 1))
  else
    echo "system_server: ${pid:-not running}"
    stable=0
  fi
  last="$pid"
  ((stable >= 6)) && exit 0
  sleep 5
done
echo 'The emulator never became ready' >&2
exit 1
