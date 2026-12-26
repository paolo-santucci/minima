#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Prints the captures to the job log as base64, as device-preview.yml does, for whoever cannot
# reach the artifact store. Of a failed attempt: the last screen, and what the system logged.
set -euo pipefail
cd store-assets/raw
find . -name '*.png' \( -not -path './_debug/*' -o -name last.png -o -name 'shot_*.png' \) | sort | while IFS= read -r file; do
  echo "-----BEGIN STORE PNG ${file#./}-----"
  openssl base64 -A -in "$file" | fold -w 20000; echo
  echo "-----END STORE PNG ${file#./}-----"
done
find . -name hierarchy.json | sort | while IFS= read -r file; do
  echo "== $file: the names a flow can select"
  grep -oE '"(text|accessibilityText|hintText)" *: *"[^"]+"' "$file" | sort -u | cut -c1-200 | head -n 120
done
