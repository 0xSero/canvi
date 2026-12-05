#!/bin/bash
# Build Canvi and install it on the machines that use it. Run from the laptop.
#   ./deploy.sh            build, then install everywhere
#   ./deploy.sh laptop     one machine: laptop, pop, omarchy, s2822, s2384, s557f, sde5c, mac
# omarchy hosts the server. Every machine gets the command, the skill in each
# agent harness it has, the rule that makes Canvi the canvas, and, where T3
# runs, the node service that hands "send to agent" comments to its threads.
set -euo pipefail
URL=https://sero-omarchy.tailadb2c1.ts.net:8443
cd "$(dirname "$0")/canvi"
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
  $1 'mkdir -p ~/.local/bin && cat > ~/.local/bin/canvi.new && chmod 755 ~/.local/bin/canvi.new' < "$B/$b"
  $1 "URL=$URL ROLE=$2 bash -s" <<'REMOTE'
set -eu
# Canvi was called Easel. Stop the old services and carry its data, login
# state and settings over to the new name, once.
if command -v systemctl >/dev/null; then
  for u in easel easel-node; do
    if [ -f ~/.config/systemd/user/$u.service ]; then
      systemctl --user disable --now --quiet $u || true
      rm -f ~/.config/systemd/user/$u.service
    fi
  done
fi
for d in .local/share .local/state .cache .config; do
  if [ -d ~/$d/easel ] && [ ! -e ~/$d/canvi ]; then mv ~/$d/easel ~/$d/canvi; fi
done
rm -f ~/.local/bin/easel ~/.local/bin/easel.prev
for d in ~/.agents ~/.claude ~/.codex ~/.pi/agent ~/.hermes ~/.factory; do rm -rf "$d/skills/easel"; done
mv ~/.local/bin/canvi.new ~/.local/bin/canvi
mkdir -p ~/.config/canvi
echo "$URL" > ~/.config/canvi/url

# The skill. ~/.agents/skills is the folder most harnesses read (Codex, Gemini,
# Cursor, opencode, Amp, Kimi, Qwen, Crush); the others listed keep their own.
mkdir -p ~/.agents
for d in ~/.agents ~/.claude ~/.codex ~/.pi/agent ~/.hermes ~/.factory; do
  if [ -d "$d" ]; then mkdir -p "$d/skills/canvi" && ~/.local/bin/canvi skill > "$d/skills/canvi/SKILL.md"; fi
done

# The rule, in the instructions each harness reads at the start of every
# session. It is kept between two marks, so a later run replaces it in place.
IFS= read -r -d '' rule <<'RULE' || true
<!-- canvi:begin -->
## The canvas is Canvi

Canvi is the canvas on this tailnet. Whenever something should be shown,
shared or published as a page (a report, dashboard, prototype, deck, document,
sheet, whiteboard or design), publish it with the `canvi` command and give the
person the link. Do not publish to claude.ai Artifacts, Claude Docs or any
other hosted canvas unless the person names that service. The `canvi` skill
says how; `canvi skill` prints it.
<!-- canvi:end -->
RULE
for f in ~/.claude/CLAUDE.md ~/.codex/AGENTS.md ~/.pi/agent/AGENTS.md ~/.config/opencode/AGENTS.md ~/.gemini/GEMINI.md ~/.factory/AGENTS.md ~/.qwen/QWEN.md ~/.hermes/SOUL.md; do
  [ -d "${f%/*}" ] || continue
  case $f in */SOUL.md) [ -f "$f" ] || continue ;; esac # Hermes: never start a persona file
  : > "$f.canvi"
  if [ -f "$f" ]; then
    awk '/<!-- (canvi|easel):begin -->/{s=1} !s{if($0=="")b++;else{for(;b>0;b--)print "";print}} /<!-- (canvi|easel):end -->/{s=0}' "$f" > "$f.canvi"
  fi
  if [ -s "$f.canvi" ]; then echo >> "$f.canvi"; fi
  printf %s "$rule" >> "$f.canvi"
  cat "$f.canvi" > "$f" # not mv: the file may be a link into a synced folder
  rm "$f.canvi"
done

unit() { # name, description, command
  printf '[Unit]\nDescription=%s\nAfter=network-online.target\n\n[Service]\nExecStart=%%h/.local/bin/canvi %s\nRestart=always\nRestartSec=3\nUMask=0077\nNoNewPrivileges=yes\n\n[Install]\nWantedBy=default.target\n' "$2" "$3" > ~/.config/systemd/user/$1.service
}
units=
if command -v systemctl >/dev/null; then
  mkdir -p ~/.config/systemd/user
  if ~/.local/bin/canvi doctor | grep -q '^ok *t3 command'; then
    units=canvi-node
    unit canvi-node "Canvi: deliver comments to T3 threads on this machine" node
  fi
  if [ "$ROLE" = server ]; then
    units="canvi $units"
    unit canvi "Canvi: the tailnet canvas" "serve --url $URL"
    tailscale serve status 2>/dev/null | grep -q "${URL#https://}" || tailscale serve --bg --https="${URL##*:}" http://127.0.0.1:7070
  fi
fi
if [ -n "$units" ]; then
  systemctl --user daemon-reload
  systemctl --user enable --quiet $units
  systemctl --user restart $units
  sleep 2
fi
~/.local/bin/canvi doctor
REMOTE
}

case "${1:-all}" in
  all)
    install omarchy server
    for m in pop laptop s2822 s2384 s557f sde5c mac; do install $m agent || echo "FAIL $m"; done ;;
  omarchy) install omarchy server ;;
  *) install "$1" agent ;;
esac
