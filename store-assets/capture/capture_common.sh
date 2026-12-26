# shellcheck shell=bash
# Incluso da capture_ios.sh e capture_android.sh.
run_capture() {
  local dest="$1" tmp n=0 f
  tmp="$(mktemp -d)"
  if [ -n "${CAPTURE_CMD:-}" ]; then
    env DEVICE_ID="$DEVICE_ID" LOCALE="$LOCALE" SHOTS_DIR="$tmp" APP_ID="$APP_ID" bash -c "$CAPTURE_CMD" || return 1
  else
    local flow; flow="$(cd "$(dirname "$FLOW")" && pwd)/$(basename "$FLOW")"
    # Le versioni di Maestro salvano in posti diversi: cartella corrente oppure --test-output-dir.
    (cd "$tmp" && maestro --device "$DEVICE_ID" test --test-output-dir "$tmp" -e APP_ID="$APP_ID" -e LOCALE="$LOCALE" "$flow") || {
      mkdir -p "${OUT}/_debug" && cp -R "$tmp" "${OUT}/_debug/$(basename "$(dirname "$dest")")-$LOCALE"
      echo "Flow fallito: guarda ${OUT}/_debug" >&2; return 1; }
  fi
  rm -rf "$dest"; mkdir -p "$dest"
  # Le catture del flow hanno il prefisso shot_, cosi' non si confondono con quelle di debug.
  while IFS= read -r f; do
    local name; name="$(basename "$f")"; cp "$f" "$dest/${name#shot_}"; n=$((n + 1))
  done < <(find "$tmp" -type f -name 'shot_*.png')
  rm -rf "$tmp"
  [ "$n" -gt 0 ] || { echo "Nessuna cattura prodotta per $dest" >&2; return 1; }
  echo "$dest: $n catture"
}
