#!/usr/bin/env bash
# core-for-linux.sh <folder>: puts a copy of TalkativeCore there that builds on Linux. CryptoKit exists only on Apple's
# systems, so the copy has Apple's swift-crypto, which has the same calls, in its place.
set -euo pipefail
core="$(cd "$(dirname "${BASH_SOURCE[0]}")/../TalkativeCore" && pwd)"
copy="$1/TalkativeCore"
mkdir -p "$copy"
rm -rf "$copy/Sources" "$copy/Tests"
cp -R "$core/Sources" "$core/Tests" "$copy/"
grep -rl '^import CryptoKit$' "$copy/Sources" "$copy/Tests" | xargs sed -i 's/^import CryptoKit$/import Crypto/'
sed -e 's#^    targets: \[$#    dependencies: [.package(url: "https://github.com/apple/swift-crypto.git", exact: "4.5.2")],\n&#' \
    -e 's#\.target(name: "TalkativeCore")#.target(name: "TalkativeCore", dependencies: [.product(name: "Crypto", package: "swift-crypto")])#' \
    "$core/Package.swift" > "$copy/Package.swift"
grep -q swift-crypto.git "$copy/Package.swift" && grep -q 'name: "Crypto"' "$copy/Package.swift"
