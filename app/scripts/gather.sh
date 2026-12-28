#!/usr/bin/env bash
# Lays the files of a release into one folder: the packages, the server's two archives, which
# launch.py fetches, latest.json and SHA256SUMS; run in app/. NOTES: a file with what is new, for the release and for the app's own page of updates.
#
#   bash scripts/gather.sh BUNDLE FOLDER PLATFORMS NOTES
set -euo pipefail
mkdir -p "$2"
node scripts/latest.mjs --bundle "$1" --out "$2/latest.json" --require "$3" --notes "$4"
cp "$1"/nsis/*-setup.exe "$1"/appimage/*.AppImage "$1"/deb/*.deb "$1"/server/*_server_windows-x64.zip "$1"/server/*_server_linux-x64.tar.gz "$2/"
(cd "$2" && sha256sum -- *.exe *.AppImage *.deb *.zip *.tar.gz latest.json > SHA256SUMS && cat SHA256SUMS)
