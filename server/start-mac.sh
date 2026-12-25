#!/bin/bash
# Tasmi AI server on a Mac — set up (first time) and start. In Terminal:
#   curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/start-mac.sh | bash
# Then type the address and token it prints into the app (Settings → Mac server). Ctrl+C stops it.
set -e
BRANCH="${TASMI_BRANCH:-claude/adoring-cray-26ezrk}"
DIR="$HOME/tasmi-server"
mkdir -p "$DIR" && cd "$DIR"
if ! command -v python3 >/dev/null; then
  echo "python3 is missing: run  xcode-select --install  (or install Python from python.org), then run this again."; exit 1
fi
if [ ! -d venv ]; then echo "First time: setting up (a few minutes)…"; python3 -m venv venv; fi
. venv/bin/activate
python3 -m pip install -q --upgrade pip
python3 -m pip install -q torch transformers numpy coremltools
curl -fsSL -o tasmi_server.py "https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/$BRANCH/server/tasmi_server.py"
curl -fsSL -o phonemes.py "https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/$BRANCH/server/phonemes.py"
curl -fsSL -o heavy.py "https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/$BRANCH/server/heavy.py"
curl -fsSL -o heavy.json "https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/$BRANCH/server/heavy.json"
# public models: don't send a saved (maybe expired) Hugging Face login
unset HF_TOKEN HUGGING_FACE_HUB_TOKEN
export HF_HUB_DISABLE_IMPLICIT_TOKEN=1
# keep the Mac awake while it serves the phone
exec caffeinate -i python3 tasmi_server.py "$@"
