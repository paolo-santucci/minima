# shellcheck shell=bash
# SPDX-License-Identifier: MPL-2.0
# Sourced by the builds: the pinned Foliate archive that `npm ci` asks for (as store-release.yml).
MINIMA_FOLIATE_SOURCE="${RUNNER_TEMP:-/tmp}/minima-foliate.tar.gz"
export MINIMA_FOLIATE_SOURCE
curl --fail --silent --show-error --location --retry 3 \
  https://codeload.github.com/johnfactotum/foliate-js/tar.gz/78914aef4466eb960965702401634c2cb348e9b1 \
  --output "$MINIMA_FOLIATE_SOURCE"
printf '%s  %s\n' 4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38 "$MINIMA_FOLIATE_SOURCE" |
  shasum -a 256 --check --strict
