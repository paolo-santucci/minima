# shellcheck shell=sh
# SPDX-License-Identifier: MPL-2.0
#
# container/profile.sh — installed as /etc/profile.d/10-minima.sh and sourced
# from /etc/bash.bashrc.
#
# The image sets these variables with ENV, but not every way of entering a
# container keeps that environment: `su -`, SSH, some terminal integrations
# and `exec` wrappers start from a clean or host environment. This file gives
# every shell the same defaults. A value that is already set is never
# overridden.
#
# POSIX sh: /etc/profile is read by sh and dash as well as bash.

export LANG="${LANG:-C.UTF-8}"

# rustup and the stable toolchain live in /opt/rustup, the rustup proxies in
# /opt/cargo/bin. CARGO_HOME stays at its default, ~/.cargo: the crate cache
# and `cargo install` belong to the user.
export RUSTUP_HOME="${RUSTUP_HOME:-/opt/rustup}"

# Android (scripts/native/android.sh, `tauri android`). The JDK is in the
# image; the SDK is not (its licence forbids redistribution): minima-bootstrap
# installs it here, in the user's home, which survives image updates. Android
# Studio uses the same default path. Tauri finds the NDK through NDK_HOME.
export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-17}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$ANDROID_HOME}"
export NDK_HOME="${NDK_HOME:-$ANDROID_HOME/ndk/29.0.13846066}"

# The Flatpak lane's builder: flatpak-builder without rofiles-fuse, which
# needs FUSE mounts a container cannot make (container/flatpak-builder.sh).
export MINIMA_FLATPAK_BUILDER_BIN="${MINIMA_FLATPAK_BUILDER_BIN:-minima-flatpak-builder}"

case ":${PATH}:" in
    *":/opt/node/bin:"*) ;;
    *) PATH="/opt/node/bin:${PATH}" ;;
esac
case ":${PATH}:" in
    *":/opt/cargo/bin:"*) ;;
    *) PATH="/opt/cargo/bin:${PATH}" ;;
esac
case ":${PATH}:" in
    *":${ANDROID_HOME}/platform-tools:"*) ;;
    *) PATH="${ANDROID_HOME}/cmdline-tools/latest/bin:${ANDROID_HOME}/platform-tools:${ANDROID_HOME}/emulator:${PATH}" ;;
esac
case ":${PATH}:" in
    *":${HOME}/.cargo/bin:"*) ;;
    *) PATH="${HOME}/.cargo/bin:${PATH}" ;;
esac
export PATH

# Marker so the helper scripts can tell that these defaults are loaded.
export MINIMA_DEV_PROFILE=1
