#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# Puts the store keys into the GitHub environment "stores", the only place the
# Store release workflow reads them from. Run it on your own computer, from the
# checkout, signed in with `gh auth login`. docs/store-release.md says where
# each value comes from. Nothing secret is printed or written to the checkout.
#
#   scripts/store-keys.sh environment              create it, usable from main only
#   scripts/store-keys.sh android                  create the upload key, once
#   scripts/store-keys.sh play <account.json>      Google service account key
#   scripts/store-keys.sh apple <AuthKey_ID.p8> <issuer-id>
#   scripts/store-keys.sh apple-signing <certificate.p12> <profile.mobileprovision>
set -euo pipefail

APP_ID=io.github.paolosantucci.minima

usage() {
  sed -n 's/^#   \(scripts\/.*\)/\1/p' "$0" >&2
  exit 2
}

set_secret() {
  gh secret set "$1" --env stores
}

create_environment() {
  gh api -X PUT 'repos/{owner}/{repo}/environments/stores' --input - >/dev/null \
    <<<'{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
  gh api -X POST 'repos/{owner}/{repo}/environments/stores/deployment-branch-policies' \
    -f name=main >/dev/null
  echo 'Environment "stores" is ready: only main can use it.'
}

# The key identifies the uploads, so an existing one is reused, never replaced.
android_key() {
  local dir=${MINIMA_KEYS_DIR:-$HOME/.config/minima-store-keys}
  local store=$dir/upload.p12 password_file=$dir/upload.password
  umask 077
  mkdir -p "$dir"
  if [[ ! -e $store ]]; then
    openssl rand -hex 24 >"$password_file"
    keytool -genkeypair -keystore "$store" -storetype PKCS12 -storepass:file "$password_file" \
      -alias upload -keyalg RSA -keysize 4096 -validity 10000 -dname 'CN=minima'
  fi
  base64 <"$store" | tr -d '\n' | set_secret ANDROID_UPLOAD_KEYSTORE
  tr -d '\n' <"$password_file" | set_secret ANDROID_UPLOAD_KEYSTORE_PASSWORD
  echo "Upload key: $dir. Keep a copy of that folder in your password manager."
}

# Nothing is stored unless Apple accepts the values.
apple_key() {
  local file=$1 issuer=$2 id
  id=$(basename "$file" .p8)
  id=${id#AuthKey_}
  APP_STORE_CONNECT_KEY=$(<"$file") APP_STORE_CONNECT_KEY_ID=$id \
    APP_STORE_CONNECT_ISSUER_ID=$issuer \
    node "$(dirname "$0")/check-apple-keys.mjs" upload "$APP_ID"
  set_secret APP_STORE_CONNECT_KEY <"$file"
  printf '%s' "$id" | set_secret APP_STORE_CONNECT_KEY_ID
  printf '%s' "$issuer" | set_secret APP_STORE_CONNECT_ISSUER_ID
}

# The certificate can be the one other apps are signed with; the profile cannot.
apple_signing() {
  local certificate profile password
  certificate=$(base64 <"$1" | tr -d '\n')
  profile=$(base64 <"$2" | tr -d '\n')
  IOS_PROFILE_BASE64=$profile node "$(dirname "$0")/check-apple-keys.mjs" signing "$APP_ID"
  read -rsp 'Password of the .p12 file: ' password
  echo
  printf '%s' "$certificate" | set_secret IOS_P12_BASE64
  printf '%s' "$password" | set_secret IOS_P12_PASSWORD
  printf '%s' "$profile" | set_secret IOS_PROFILE_BASE64
}

case "${1:-}:$#" in
  environment:1) create_environment ;;
  android:1) android_key ;;
  play:2) set_secret PLAY_SERVICE_ACCOUNT <"$2" ;;
  apple:3) apple_key "$2" "$3" ;;
  apple-signing:3) apple_signing "$2" "$3" ;;
  *) usage ;;
esac
