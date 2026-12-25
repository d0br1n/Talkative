#!/usr/bin/env bash
# Pictures of the app in the simulator, in every situation of Demo.swift: screens.sh <out-dir>
# (macOS with Xcode and XcodeGen; runs on the CI runner). A big and a small iPhone, dark and light.
set -euo pipefail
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
  local label="$1" type="$2" look="$3" id
  shift 3
  id="$(xcrun simctl create "talkative-$label-$look" "$type" "$runtime")"
  xcrun simctl boot "$id"
  xcrun simctl bootstatus "$id" >/dev/null
  xcrun simctl ui "$id" appearance "$look"
  xcrun simctl status_bar "$id" override --time 9:41 --batteryState charged --batteryLevel 100
  xcrun simctl install "$id" "$app"
  for s in "$@"; do
    xcrun simctl launch --terminate-running-process "$id" "$app_id" -demo "$s" >/dev/null
    sleep 3
    xcrun simctl io "$id" screenshot "$out/$label-$look-$s.png" >/dev/null
  done
  xcrun simctl delete "$id"
}

all=(empty working speaking approval two approving muted stopping typing code down settings sessions pair computer relay offer)
shoot big "$(device ' Pro$')" dark "${all[@]}" & big=$!
shoot small "$(device 'SE .3rd')" dark approval two typing asked settings sessions pair working computer relay offer & small=$!
# macOS has bash 3.2: no wait -n
wait "$big"; wait "$small"
shoot big "$(device ' Pro$')" light working approval muted settings sessions pair code computer relay offer
ls -la "$out"
