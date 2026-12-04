#!/bin/bash
# Build Easel and install it on the machines that use it. Run from the laptop.
#   ./deploy.sh            build, then install everywhere
#   ./deploy.sh laptop     one machine: laptop, pop, or omarchy
# omarchy hosts the server; every machine gets the command, the skill and the
# node service that hands "send to agent" comments to its T3 threads.
set -euo pipefail
URL=https://sero-omarchy.tailadb2c1.ts.net:8443
cd "$(dirname "$0")/easel"
export PATH="$(mise where go@latest)/bin:$PATH"
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o easel .

S='ssh -T -o BatchMode=yes -o ConnectTimeout=15'
q() { printf '%q' "$1"; }
laptop()  { bash -c "$1"; }
pop()     { $S spark-2822 "$S pop-os $(q "$1")"; }
omarchy() { $S spark-2822 "$S pop-os $(q "$S sero-omarchy@sero-omarchy $(q "$1")")"; }

install() { # $1 = machine, $2 = server|agent
  echo "== $1"
  $1 'mkdir -p ~/.local/bin && cat > ~/.local/bin/easel.new && chmod 755 ~/.local/bin/easel.new' < easel
  $1 "URL=$URL ROLE=$2 bash -s" <<'REMOTE'
set -eu
mv ~/.local/bin/easel.new ~/.local/bin/easel
mkdir -p ~/.config/easel ~/.config/systemd/user
echo "$URL" > ~/.config/easel/url
for d in ~/.claude ~/.codex; do
  [ -d "$d" ] && mkdir -p "$d/skills/easel" && ~/.local/bin/easel skill > "$d/skills/easel/SKILL.md"
done
unit() { # name, description, command
  printf '[Unit]\nDescription=%s\nAfter=network-online.target\n\n[Service]\nExecStart=%%h/.local/bin/easel %s\nRestart=always\nRestartSec=3\nUMask=0077\nNoNewPrivileges=yes\n\n[Install]\nWantedBy=default.target\n' "$2" "$3" > ~/.config/systemd/user/$1.service
}
units=easel-node
unit easel-node "Easel: deliver comments to T3 threads on this machine" node
if [ "$ROLE" = server ]; then
  units="easel easel-node"
  unit easel "Easel: the tailnet canvas" "serve --url $URL"
  tailscale serve status 2>/dev/null | grep -q "${URL#https://}" || tailscale serve --bg --https="${URL##*:}" http://127.0.0.1:7070
fi
systemctl --user daemon-reload
systemctl --user enable --quiet $units
systemctl --user restart $units
sleep 2
~/.local/bin/easel doctor
REMOTE
}

case "${1:-all}" in
  all) install omarchy server; install pop agent; install laptop agent ;;
  omarchy) install omarchy server ;;
  *) install "$1" agent ;;
esac
