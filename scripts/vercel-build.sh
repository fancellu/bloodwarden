#!/usr/bin/env bash
# Builds the web version into dist/ on Vercel's build machine (Amazon Linux 2023, x86_64).
# Vercel runs this as the build command (see vercel.json). The machine has curl, tar and dnf, but no
# Blood and no recent Clang, so both are fetched here.
#
# To try it locally in the same OS, see "Deploy to Vercel" in README.md.
set -euo pipefail

BLOOD_VERSION="0.0.28" # keep in step with workspace.blood
LLVM="22"
TOOLS="$HOME/.bloodwarden-tools"
BLOOD_HOME="$TOOLS/blood-$BLOOD_VERSION"

cd "$(dirname "$0")/.."

# Clang turns Blood's output into WebAssembly, and LLD links it.
if ! command -v "clang-$LLVM" >/dev/null || ! command -v "wasm-ld-$LLVM" >/dev/null; then
    echo "==> Installing Clang $LLVM"
    dnf install -y -q "clang$LLVM" "lld$LLVM"
fi
BLOOD_CC="$(command -v "clang-$LLVM")"
BLOOD_WASM_LD="$(command -v "wasm-ld-$LLVM")"
export BLOOD_CC BLOOD_WASM_LD

if [ ! -x "$BLOOD_HOME/blood" ]; then
    echo "==> Installing Blood $BLOOD_VERSION"
    archive="blood-$BLOOD_VERSION-linux-x86_64.tar.gz"
    release="https://github.com/anomalyco/blood/releases/download/v$BLOOD_VERSION"
    download="$(mktemp -d)"
    curl -fsSL --retry 3 -o "$download/$archive" "$release/$archive"
    curl -fsSL --retry 3 -o "$download/SHA256SUMS.txt" "$release/SHA256SUMS.txt"
    (cd "$download" && grep "  $archive\$" SHA256SUMS.txt | sha256sum -c -)
    mkdir -p "$BLOOD_HOME"
    tar -xzf "$download/$archive" -C "$BLOOD_HOME"
    rm -rf "$download"
fi
export PATH="$BLOOD_HOME:$PATH"

blood --version
"$BLOOD_CC" --version | head -n 1

echo "==> Building"
sh scripts/build-web.sh

echo "==> Done"
ls -l dist
