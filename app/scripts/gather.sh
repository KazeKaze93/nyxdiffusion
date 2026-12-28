#!/usr/bin/env bash
# Lays the files of a release into one folder: the packages, latest.json and SHA256SUMS; run in
# app/. The notes are docs/release-notes/VERSION.md when that is there.
#
#   bash scripts/gather.sh BUNDLE FOLDER PLATFORMS
set -euo pipefail
version=$(node scripts/versions.mjs)
notes="../docs/release-notes/$version.md"
mkdir -p "$2"
given=(--bundle "$1" --out "$2/latest.json" --require "$3")
if [ -f "$notes" ]; then given+=(--notes "$notes"); fi
node scripts/latest.mjs "${given[@]}"
cp "$1"/nsis/*-setup.exe "$1"/appimage/*.AppImage "$1"/deb/*.deb "$2/"
(cd "$2" && sha256sum -- *.exe *.AppImage *.deb latest.json > SHA256SUMS && cat SHA256SUMS)
