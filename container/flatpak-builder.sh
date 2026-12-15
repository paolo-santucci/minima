#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# container/flatpak-builder.sh — installed as `minima-flatpak-builder`, the
# flatpak-builder the Flatpak lane uses in this container (the profile sets
# MINIMA_FLATPAK_BUILDER_BIN to it; scripts/native/flatpak.sh reads it).
#
# It adds --disable-rofiles-fuse. rofiles-fuse protects flatpak-builder's
# cache from a build that writes into hard-linked files; mounting it needs
# FUSE mounts, which an unprivileged container cannot make (fusermount3:
# "mount failed: Operation not permitted"). Without it the build copies the
# files instead: slower, same result.
set -euo pipefail
exec flatpak-builder --disable-rofiles-fuse "$@"
