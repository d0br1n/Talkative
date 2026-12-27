#!/usr/bin/env bash
# Tests TalkativeCore on Linux, in a copy: see core-for-linux.sh. The package itself depends on nothing.
set -euo pipefail
work="${1:-$(mktemp -d)}"
"$(dirname "${BASH_SOURCE[0]}")/core-for-linux.sh" "$work"
cd "$work/TalkativeCore"
swift test
