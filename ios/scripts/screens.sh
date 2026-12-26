#!/usr/bin/env bash
# Pictures of the app in the simulator, in every situation of Demo.swift: screens.sh <out-dir> [big-dark|small-dark|big-light]
# (macOS with Xcode and XcodeGen; runs on the CI runner). A big and a small iPhone, dark and light; all of them
# without a second argument.
set -euo pipefail
only="${2:-}"
case "$only" in ""|big-dark|small-dark|big-light) ;; *) echo "no such set: $only" >&2; exit 2 ;; esac
out="$(mkdir -p "$1" && cd "$1" && pwd)"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo"
app_id=io.github.d0br1n.talkative

xcodegen generate --spec ios/project.yml
xcodebuild \
  -project ios/Talkative.xcodeproj -scheme Talkative -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath ios/build-sim -clonedSourcePackagesDirPath ios/build/SourcePackages \
  CODE_SIGNING_ALLOWED=NO ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
  -skipMacroValidation -skipPackagePluginValidation -quiet build
app=ios/build-sim/Build/Products/Debug-iphonesimulator/Talkative.app

runtime="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys; print([r["identifier"] for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"]=="iOS"][-1])')"
device() { # the newest iPhone whose name matches
  xcrun simctl list devicetypes -j | python3 -c '
import json, re, sys
found = [(int((re.findall(r"\d+", d["name"]) or [0])[0]), d["identifier"]) for d in json.load(sys.stdin)["devicetypes"]
         if d.get("productFamily") == "iPhone" and re.search(sys.argv[1], d["name"])]
print(max(found)[1])' "$1"
}

shoot() { # <label> <device type> <appearance> <situations...>
  local label="$1" type="$2" look="$3" id size
  shift 3
  id="$(xcrun simctl create "talkative-$label-$look" "$type" "$runtime")"
  xcrun simctl boot "$id"
  xcrun simctl bootstatus "$id" >/dev/null
  xcrun simctl ui "$id" appearance "$look"
  xcrun simctl status_bar "$id" override --time 9:41 --batteryState charged --batteryLevel 100
  xcrun simctl install "$id" "$app"
  for s in "$@"; do # "new@largest": in the largest text size
    size=large
    case "$s" in *@largest) size=accessibility-extra-extra-extra-large ;; esac
    xcrun simctl ui "$id" content_size "$size"
    xcrun simctl launch --terminate-running-process "$id" "$app_id" -demo "${s%@*}" >/dev/null
    sleep 4
    xcrun simctl io "$id" screenshot "$out/$label-$look-$s.png" >/dev/null
  done
  xcrun simctl delete "$id"
}

take() { # <set>
  case "$1" in
    big-dark) shoot big "$(device ' Pro$')" dark empty working speaking approval two approving muted stopping typing code down settings sessions pair computer relay offer new alone started commands command nocommands commandnew meant ;;
    small-dark) shoot small "$(device 'SE .3rd')" dark approval two typing asked settings sessions pair working computer relay offer new unsure new@largest commands command command@largest commands@largest ;;
    big-light) shoot big "$(device ' Pro$')" light working approval muted settings sessions pair code computer relay offer new commands command ;;
  esac
}
if [ -n "$only" ]; then take "$only"; else for set in big-dark small-dark big-light; do take "$set"; done; fi
ls -la "$out"
