#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# container/dbus.sh — installed as `minima-dbus`. Runs a command with a
# private D-Bus session that also answers for the system bus:
#
#   minima-dbus bash scripts/native/flatpak.sh preflight /tmp/out
#   minima-dbus flatpak run --command=pkg-config org.gnome.Sdk//51 --modversion webkit2gtk-4.1
#
# A container has no system bus, and `flatpak run` refuses to start without
# one (it asks it for the parental controls policy). The private bus gives it
# an answer ("no such service"), which flatpak treats as "no policy". Nothing
# on the host is reached: the bus lives and ends with the command.
set -euo pipefail

if [[ $# -eq 0 ]]; then
    echo "usage: minima-dbus COMMAND [ARG]..." >&2
    exit 2
fi
if [[ -n "${MINIMA_DBUS_ACTIVE:-}" ]]; then
    exec "$@"
fi
# shellcheck disable=SC2016 # expanded by the inner shell, on purpose
exec dbus-run-session -- sh -c \
    'DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" MINIMA_DBUS_ACTIVE=1 exec "$@"' minima-dbus "$@"
