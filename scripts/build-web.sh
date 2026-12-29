#!/bin/sh
# Builds the browser version into dist/, ready to upload to any static host.
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist/licenses
cp web/public/index.html web/public/host.js web/public/quality.js dist/
cp LICENSE licenses/* dist/licenses/
blood build bloodwarden.web --target wasm32-unknown-unknown --emit cdylib --opt 3 -o dist/bloodwarden.wasm
