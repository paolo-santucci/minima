#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Simulator build for the store screenshots: leaves store-assets/capture/App.app.
set -euo pipefail
source store-assets/capture/foliate.sh
rustup target add aarch64-apple-ios-sim
command -v xcodegen >/dev/null 2>&1 || brew install xcodegen
command -v pod >/dev/null 2>&1 || brew install cocoapods
npm ci
node_modules/.bin/tauri ios init --ci --skip-targets-install
node_modules/.bin/tauri ios build --debug --target aarch64-sim --no-sign --ci -- --locked
rm -rf store-assets/capture/App.app
cp -R src-tauri/gen/apple/build/arm64-sim/Minima.app store-assets/capture/App.app
