#!/usr/bin/env bash
# Tests the app's own classes (AppModel and Room/) on Linux, against stand-ins for LiveKit and Apple's frameworks:
# see ios/AppOnLinux/README.md. The screens are not in it.
set -euo pipefail
ios="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="${1:-$(mktemp -d)}"
"$ios/scripts/core-for-linux.sh" "$work"
app="$work/AppOnLinux"
mkdir -p "$app"
rm -rf "$app/Sources" "$app/Tests"
cp -R "$ios/AppOnLinux/." "$app/"
mkdir -p "$app/Sources/App"
cp "$ios/Talkative/App/AppModel.swift" "$ios"/Talkative/Room/*.swift "$app/Sources/App/"
# Minutes become moments. A wait that is gone or has another name ends this, so that no test waits for nothing.
shorten() { # file, name, type, moment
  grep -q "static let $2: $3 = " "$app/Sources/App/$1" || { echo "no wait called $2 in $1" >&2; exit 1; }
  sed -i -E "s/(private )?static let $2: $3 = .*/static var $2: $3 = $4/" "$app/Sources/App/$1"
}
shorten RoomController.swift republishTime UInt64 150_000_000
shorten RoomController.swift wakeTime UInt64 50_000_000
shorten RoomController.swift serverMemory TimeInterval 20
shorten AppModel.swift micTries '\[UInt64\]' '[100_000_000, 100_000_000, 100_000_000]'
shorten AppModel.swift micAnswer UInt64 100_000_000
cd "$app"
swift build --build-tests
swift test --skip-build --parallel
