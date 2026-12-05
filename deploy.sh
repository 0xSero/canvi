#!/bin/bash
# Build Canvi from this checkout and install it on several machines at once.
# One machine needs only install.sh; this is for keeping a fleet on one build.
#
#   ./deploy.sh              every machine
#   ./deploy.sh NAME...      the machines named
#
# The machines are yours, so they are listed outside the repository, in
# ~/.config/canvi/fleet (or the file $CANVI_FLEET names). It is a shell file:
#
#   server=host                          # the machine that hosts the canvas
#   machines="host here other"           # every machine, the host first
#   host()  { ssh -T host "$1"; }        # one function per machine: run a command there
#   here()  { bash -c "$1"; }
#   other() { ssh -T me@other "$1"; }
set -euo pipefail
cd "$(dirname "$0")"
. "${CANVI_FLEET:-$HOME/.config/canvi/fleet}"
B=$(mktemp -d)
trap 'rm -rf "$B"' EXIT
for t in linux/amd64 linux/arm64 darwin/arm64; do
  (cd canvi && CGO_ENABLED=0 GOOS=${t%/*} GOARCH=${t#*/} go build -trimpath -ldflags='-s -w' -o "$B/${t%/*}-${t#*/}" .)
done

install() { # machine
  echo "== $1"
  case "$($1 'uname -sm' < /dev/null)" in
    'Linux x86_64') b=linux-amd64 ;; 'Linux aarch64') b=linux-arm64 ;; 'Darwin arm64') b=darwin-arm64 ;;
    *) echo "FAIL cannot reach $1, or do not know its kind"; return 1 ;;
  esac
  $1 'mkdir -p ~/.local/bin && cat > ~/.local/bin/canvi.new' < "$B/$b"
  if [ "$1" = "$server" ]; then
    $1 'bash -s -- server' < install.sh
  else # the address is the host's to give
    $1 "bash -s -- $($server 'cat ~/.config/canvi/url' < /dev/null)" < install.sh
  fi
}
for m in ${@:-$machines}; do install "$m" || echo "FAIL $m"; done
