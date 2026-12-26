#!/bin/sh
# Puts Talkative on this computer, or updates it. Everything goes into ~/.talkative (or $TALKATIVE_HOME):
#   bin/   Bun, uv and the launcher `talkative`
#   app/   the program, in the version of this plugin
# It uses no sudo, starts nothing, opens no port and changes nothing outside that folder.
# Next: ~/.talkative/bin/talkative setup
#
# TALKATIVE_SOURCE=<folder> uses a checkout instead of downloading the program.
set -eu

VERSION=0.7.0
REPO=https://github.com/d0br1n/Talkative
BUN=1.5.0
UV=0.14.0

HOME_DIR=${TALKATIVE_HOME:-$HOME/.talkative}
BIN=$HOME_DIR/bin

say() { printf '%s\n' "$*"; }
fail() { printf 'install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    # the plain build needs AVX2
    if grep -q avx2 /proc/cpuinfo 2>/dev/null; then
      bun=bun-linux-x64 bun_sum=a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e
    else
      bun=bun-linux-x64-baseline bun_sum=95e57eecbe15d4570b0353bad0e9eee33656c8a4e533aee867781adbe2da701d
    fi
    uv=uv-x86_64-unknown-linux-gnu uv_sum=5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9 ;;
  Linux-aarch64 | Linux-arm64)
    bun=bun-linux-aarch64 bun_sum=24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159
    uv=uv-aarch64-unknown-linux-gnu uv_sum=8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef ;;
  Darwin-arm64)
    bun=bun-darwin-aarch64 bun_sum=f194c2c97c18cf3b1e55b5be86bcc6f31d8fb614e196da266986df44027e6e67
    uv=uv-aarch64-apple-darwin uv_sum=9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1 ;;
  Darwin-x86_64)
    bun=bun-darwin-x64-baseline bun_sum=4a680c67c2534ead464546ef32f541a74de6559790ff9876e029e937d0dfc4ec
    uv=uv-x86_64-apple-darwin uv_sum=07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45 ;;
  *) fail "Talkative runs on Linux and on the Mac. On Windows, install it inside WSL2." ;;
esac

# bzip2 is for the speech models, which `talkative setup` gets
for need in curl tar bzip2; do
  command -v "$need" >/dev/null || fail "$need is missing: install it with this computer's package manager"
done

mkdir -p "$BIN"
chmod 700 "$HOME_DIR"
# what a run that was killed left behind; a younger one may still be running
find "$HOME_DIR" -maxdepth 1 -name '.install-*' -mmin +60 -exec rm -rf {} +
tmp=$(mktemp -d "$HOME_DIR/.install-XXXXXX")
clean() {
  # stopped between taking the old version away and putting the new one there
  if [ -e "$tmp/old" ] && [ ! -e "$HOME_DIR/app" ]; then mv "$tmp/old" "$HOME_DIR/app"; fi
  rm -rf "$tmp"
}
trap clean EXIT
trap 'exit 1' HUP INT TERM

sum() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# an agent reads what this says, and a progress bar is a lot of it
if [ -t 2 ]; then bar=--progress-bar; else bar=-sS; fi

# fetch <url> <sha256 or -> <file>
fetch() {
  curl -fL --proto =https --retry 3 --connect-timeout 20 --speed-limit 1000 --speed-time 60 "$bar" -o "$3" "$1" || fail "could not download $1"
  [ "$2" = - ] || [ "$(sum "$3")" = "$2" ] || fail "$1 is not the file this version was tested with; nothing was installed"
}

unzip_to() {
  if command -v unzip >/dev/null; then unzip -q "$1" -d "$2"
  elif command -v python3 >/dev/null; then python3 -m zipfile -e "$1" "$2"
  else fail "unzip is missing"; fi
}

if [ "$("$BIN/bun" --version 2>/dev/null || true)" != "$BUN" ]; then
  say "Getting Bun $BUN"
  fetch "https://github.com/oven-sh/bun/releases/download/bun-v$BUN/$bun.zip" "$bun_sum" "$tmp/bun.zip"
  unzip_to "$tmp/bun.zip" "$tmp"
  chmod 755 "$tmp/$bun/bun"
  "$tmp/$bun/bun" --version >/dev/null || fail "Bun does not run on this computer. On Linux, Talkative needs glibc: Alpine has none"
  mv -f "$tmp/$bun/bun" "$BIN/bun"
fi

if ! "$BIN/uv" --version 2>/dev/null | grep -q "^uv $UV"; then
  say "Getting uv $UV"
  fetch "https://github.com/astral-sh/uv/releases/download/$UV/$uv.tar.gz" "$uv_sum" "$tmp/uv.tar.gz"
  tar -xzf "$tmp/uv.tar.gz" -C "$tmp"
  mv -f "$tmp/$uv/uv" "$BIN/uv"
fi

if [ -n "${TALKATIVE_SOURCE:-}" ]; then
  app=$(cd "$TALKATIVE_SOURCE" && pwd)
  [ -f "$app/src/main.ts" ] || fail "$app is not a checkout of Talkative"
  say "Using the checkout in $app"
else
  app=$HOME_DIR/app
  if [ "$(cat "$app/.version" 2>/dev/null || true)" != "$VERSION" ]; then
    say "Getting Talkative $VERSION"
    # before its release, a version is what is on the main branch
    ref=tags/v$VERSION
    [ "$(curl -sIL -o /dev/null -w '%{http_code}' --proto =https --connect-timeout 20 "$REPO/archive/refs/$ref.tar.gz")" != 404 ] || ref=heads/main
    fetch "$REPO/archive/refs/$ref.tar.gz" - "$tmp/app.tar.gz"
    mkdir "$tmp/app"
    tar -xzf "$tmp/app.tar.gz" -C "$tmp/app" --strip-components 1
    # it is finished before it takes the place of the old one
    (cd "$tmp/app" && BUN_INSTALL_CACHE_DIR="$tmp/cache" "$BIN/bun" install --frozen-lockfile --production --silent) || fail "could not install what Talkative needs"
    printf '%s' "$VERSION" >"$tmp/app/.version"
    if [ -e "$app" ]; then
      mv "$app" "$tmp/old"
      update=1
    fi
    mv "$tmp/app" "$app"
  fi
fi
[ -d "$app/node_modules" ] || (cd "$app" && BUN_INSTALL_CACHE_DIR="$tmp/cache" "$BIN/bun" install --frozen-lockfile --silent)

# it is run in the owner's projects: nothing in the folder it is run in may set it up, or add code to it
cat >"$tmp/talkative" <<EOF
#!/bin/sh
# Bun would keep its cache in ~/.bun
export BUN_RUNTIME_TRANSPILER_CACHE_PATH="$HOME_DIR/cache"
exec "$BIN/bun" --no-env-file --config=/dev/null "$app/src/main.ts" "\$@"
EOF
chmod 755 "$tmp/talkative"
mv -f "$tmp/talkative" "$BIN/talkative"

say "Talkative $VERSION is in $HOME_DIR. Next: $BIN/talkative setup"
if [ -n "${update:-}" ]; then say "What runs now is still the old version: \`$BIN/talkative start\`, after that, restarts it."; fi
