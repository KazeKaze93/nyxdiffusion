#!/usr/bin/env bash
# Signs the packages under a folder for the updater, with the key in TAURI_SIGNING_PRIVATE_KEY and
# its password in TAURI_SIGNING_PRIVATE_KEY_PASSWORD; run in app/. The version goes into each
# signature: the app refuses one without it.
#
#   bash scripts/sign.sh FOLDER VERSION
set -euo pipefail
[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || { echo "No key: TAURI_SIGNING_PRIVATE_KEY is empty" >&2; exit 1; }
found=0
while IFS= read -r -d '' file; do
  # What it prints is the signature, which is public; it is in the .sig file as well.
  npx --no-install tauri signer sign --app-version "$2" "$file" > /dev/null
  echo "signed: $(basename "$file")"
  found=$((found + 1))
done < <(find "$1" -type f \( -name '*.exe' -o -name '*.AppImage' -o -name '*.deb' \) -print0)
[ "$found" -gt 0 ] || { echo "No package in $1" >&2; exit 1; }
