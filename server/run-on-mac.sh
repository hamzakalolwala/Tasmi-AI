#!/bin/bash
# Tasmi AI on a Mac by itself — the Quran model runs on this Mac and listens through its own microphone; no phone.
# In Terminal:
#   curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/run-on-mac.sh | bash
# The first time takes a while (Python packages + the ~1.6 GB model). Then Chrome opens http://localhost:8765 —
# allow the microphone, pick a page, tap Start. Ctrl+C in Terminal stops it. Run the same line again to update.
# For another computer too (a MacBook on the same Wi-Fi; this Mac listens for it), the same line with --share at the end:
#   curl -fsSL …/server/run-on-mac.sh | bash -s -- --share
# It prints a link to open there: the website, connected to this Mac.
# For any Wi-Fi (this Mac hosts Tasmi on the internet, free, through Tailscale Funnel): the same line with --host at the end.
set -e
BRANCH="${TASMI_BRANCH:-claude/adoring-cray-26ezrk}"
DIR="$HOME/tasmi-server"
PORT="${TASMI_PORT:-8765}"
# --host: the tunnel first (Tailscale has to be installed and signed in once)
HOST=""; ARGS=()
for x in "$@"; do if [ "$x" = "--host" ]; then HOST=1; else ARGS+=("$x"); fi; done
if [ -n "$HOST" ]; then
  export TAILSCALE_BE_CLI=1                       # (the app in Applications answers as a command)
  TS="$(command -v tailscale || true)"
  [ -n "$TS" ] || TS="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
  if [ ! -x "$TS" ]; then
    echo; echo "Tailscale is not installed on this Mac yet. Its download page opens now: install it, open it, sign in."
    echo "Then paste the same line here again."
    open "https://tailscale.com/download/mac" </dev/null 2>/dev/null || true; exit 1
  fi
  ts_self() { "$TS" status --json </dev/null 2>/dev/null | python3 -c 'import json,sys
try: d=json.load(sys.stdin)
except Exception: d={}
print((d.get("Self") or {}).get("DNSName","").rstrip(".") if d.get("BackendState")=="Running" else "")'; }
  NAME="$(ts_self)"
  if [ -z "$NAME" ]; then
    echo; echo "Tailscale is not connected. Click its icon at the top right of the screen, sign in, and switch it on."
    echo "Waiting for it (up to 5 minutes)…"
    open -a Tailscale </dev/null 2>/dev/null || true
    for i in $(seq 1 100); do sleep 3; NAME="$(ts_self)"; [ -z "$NAME" ] || break; done
    [ -n "$NAME" ] || { echo "Still not connected. Connect Tailscale, then paste the same line again."; exit 1; }
  fi
  echo; echo "Opening the tunnel. If a link appears below, open it, click Enable, and come back here."
  if ! "$TS" funnel --yes --bg 8766 </dev/null; then
    echo; echo "The tunnel could not be opened. Copy everything above and send it to Claude."; exit 1
  fi
  ARGS+=(--host "https://$NAME")
fi
mkdir -p "$DIR" && cd "$DIR"
if ! command -v python3 >/dev/null; then
  echo "python3 is missing: run  xcode-select --install  (or install Python from python.org), then run this again."; exit 1
fi
echo "Getting the latest Tasmi AI…"
TMP="$(mktemp -d)"
curl -fsSL -o "$TMP/tasmi.zip" "https://codeload.github.com/hamzakalolwala/Tasmi-AI/zip/refs/heads/$BRANCH"
unzip -q "$TMP/tasmi.zip" -d "$TMP"
SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
rm -rf site && cp -R "$SRC/site" site && cp "$SRC/server/tasmi_server.py" tasmi_server.py && cp "$SRC/server/phonemes.py" phonemes.py && cp "$SRC/server/heavy.py" heavy.py && cp "$SRC/server/heavy.json" heavy.json && cp "$SRC/server/voice_sounds.py" "$SRC/server/voice_align.js" "$SRC/server/voice_split.js" .
rm -rf "$TMP"
if [ ! -d venv ]; then echo "First time: setting up Python (a few minutes)…"; python3 -m venv venv; fi
. venv/bin/activate
python3 -m pip install -q --upgrade pip
python3 -m pip install -q torch transformers numpy coremltools
# Husain's voice made before every word had a clip of its own: split the joined ones (once, a few seconds)
if [ -f "$HOME/tasmi-voice/index.json" ] && command -v node >/dev/null; then node voice_split.js site "$HOME/tasmi-voice" || echo "(his joined words could not be split)"; fi
# public models: don't send a saved (maybe expired) Hugging Face login
unset HF_TOKEN HUGGING_FACE_HUB_TOKEN
export HF_HUB_DISABLE_IMPLICIT_TOKEN=1
# open the page as soon as the model is ready (Chrome if it is there: its speech recognition works best)
(
  for i in $(seq 1 600); do
    if curl -fs "http://localhost:$PORT/health" >/dev/null 2>&1; then
      if [ -d "/Applications/Google Chrome.app" ]; then open -a "Google Chrome" "http://localhost:$PORT/"; else open "http://localhost:$PORT/"; fi
      exit 0
    fi
    sleep 1
  done
) &
# keep the Mac awake while it listens
exec caffeinate -i python3 tasmi_server.py --local --port "$PORT" ${ARGS[@]+"${ARGS[@]}"}
