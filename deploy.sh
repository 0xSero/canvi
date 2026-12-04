#!/bin/bash
# Build Easel and install it on the machines that use it. Run from the laptop.
#   ./deploy.sh            build, then install everywhere
#   ./deploy.sh laptop     one machine: laptop, pop, omarchy, s2822, s2384, s557f, sde5c, mac
# omarchy hosts the server. Every machine gets the command, the skill in each
# agent harness it has, the rule that makes Easel the canvas, and, where T3
# runs, the node service that hands "send to agent" comments to its threads.
set -euo pipefail
URL=https://sero-omarchy.tailadb2c1.ts.net:8443
cd "$(dirname "$0")/easel"
export PATH="$(mise where go@latest)/bin:$PATH"
B=$(mktemp -d)
trap 'rm -rf "$B"' EXIT
for t in linux/amd64 linux/arm64 darwin/arm64; do
  CGO_ENABLED=0 GOOS=${t%/*} GOARCH=${t#*/} go build -trimpath -ldflags='-s -w' -o "$B/${t%/*}-${t#*/}" .
done

S='ssh -T -o BatchMode=yes -o ConnectTimeout=15'
q() { printf '%q' "$1"; }
laptop()  { bash -c "$1"; }
pop()     { $S spark-2822 "$S pop-os $(q "$1")"; }
omarchy() { $S spark-2822 "$S pop-os $(q "$S sero-omarchy@sero-omarchy $(q "$1")")"; }
s2822()   { $S spark-2822 "$1"; }
s2384()   { $S spark-2384 "$1"; }
s557f()   { $S valentine@spark-557f "$1"; }
sde5c()   { $S valentine@spark-de5c "$1"; }
mac()     { $S macmini "$1"; }

install() { # $1 = machine, $2 = server|agent
  echo "== $1"
  case "$($1 'uname -sm' < /dev/null)" in
    'Linux x86_64') b=linux-amd64 ;; 'Linux aarch64') b=linux-arm64 ;; 'Darwin arm64') b=darwin-arm64 ;;
    *) echo "FAIL cannot reach $1, or do not know its kind"; return 1 ;;
  esac
  $1 'mkdir -p ~/.local/bin && cat > ~/.local/bin/easel.new && chmod 755 ~/.local/bin/easel.new' < "$B/$b"
  $1 "URL=$URL ROLE=$2 bash -s" <<'REMOTE'
set -eu
mv ~/.local/bin/easel.new ~/.local/bin/easel
mkdir -p ~/.config/easel
echo "$URL" > ~/.config/easel/url

# The skill. ~/.agents/skills is the folder most harnesses read (Codex, Gemini,
# Cursor, opencode, Amp, Kimi, Qwen, Crush); the others listed keep their own.
mkdir -p ~/.agents
for d in ~/.agents ~/.claude ~/.codex ~/.pi/agent ~/.hermes ~/.factory; do
  if [ -d "$d" ]; then mkdir -p "$d/skills/easel" && ~/.local/bin/easel skill > "$d/skills/easel/SKILL.md"; fi
done

# The rule, in the instructions each harness reads at the start of every
# session. It is kept between two marks, so a later run replaces it in place.
IFS= read -r -d '' rule <<'RULE' || true
<!-- easel:begin -->
## The canvas is Easel

Easel is the canvas on this tailnet. Whenever something should be shown,
shared or published as a page (a report, dashboard, prototype, deck, document,
sheet, whiteboard or design), publish it with the `easel` command and give the
person the link. Do not publish to claude.ai Artifacts, Claude Docs or any
other hosted canvas unless the person names that service. The `easel` skill
says how; `easel skill` prints it.
<!-- easel:end -->
RULE
for f in ~/.claude/CLAUDE.md ~/.codex/AGENTS.md ~/.pi/agent/AGENTS.md ~/.config/opencode/AGENTS.md ~/.gemini/GEMINI.md ~/.factory/AGENTS.md ~/.qwen/QWEN.md ~/.hermes/SOUL.md; do
  [ -d "${f%/*}" ] || continue
  case $f in */SOUL.md) [ -f "$f" ] || continue ;; esac # Hermes: never start a persona file
  : > "$f.easel"
  if [ -f "$f" ]; then
    awk '/<!-- easel:begin -->/{s=1} !s{if($0=="")b++;else{for(;b>0;b--)print "";print}} /<!-- easel:end -->/{s=0}' "$f" > "$f.easel"
  fi
  if [ -s "$f.easel" ]; then echo >> "$f.easel"; fi
  printf %s "$rule" >> "$f.easel"
  cat "$f.easel" > "$f" # not mv: the file may be a link into a synced folder
  rm "$f.easel"
done

unit() { # name, description, command
  printf '[Unit]\nDescription=%s\nAfter=network-online.target\n\n[Service]\nExecStart=%%h/.local/bin/easel %s\nRestart=always\nRestartSec=3\nUMask=0077\nNoNewPrivileges=yes\n\n[Install]\nWantedBy=default.target\n' "$2" "$3" > ~/.config/systemd/user/$1.service
}
units=
if command -v systemctl >/dev/null; then
  mkdir -p ~/.config/systemd/user
  if ~/.local/bin/easel doctor | grep -q '^ok *t3 command'; then
    units=easel-node
    unit easel-node "Easel: deliver comments to T3 threads on this machine" node
  fi
  if [ "$ROLE" = server ]; then
    units="easel $units"
    unit easel "Easel: the tailnet canvas" "serve --url $URL"
    tailscale serve status 2>/dev/null | grep -q "${URL#https://}" || tailscale serve --bg --https="${URL##*:}" http://127.0.0.1:7070
  fi
fi
if [ -n "$units" ]; then
  systemctl --user daemon-reload
  systemctl --user enable --quiet $units
  systemctl --user restart $units
  sleep 2
fi
~/.local/bin/easel doctor
REMOTE
}

case "${1:-all}" in
  all)
    install omarchy server
    for m in pop laptop s2822 s2384 s557f sde5c mac; do install $m agent || echo "FAIL $m"; done ;;
  omarchy) install omarchy server ;;
  *) install "$1" agent ;;
esac
