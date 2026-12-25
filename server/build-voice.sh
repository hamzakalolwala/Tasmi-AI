#!/bin/bash
# Husain's voice for the corrections: finds every word in his recordings (once; ~2 hours for 24 h of audio on an M1).
# In Terminal:
#   curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/build-voice.sh | bash
# Recordings: ~/Downloads/WhatsApp Audio*.mp3 (or give a folder: … | bash -s -- "/path/to/folder"). It can be stopped
# and run again: finished recordings are skipped. Then run run-on-mac.sh as usual — mistakes are said in his voice.
set -e
BRANCH="${TASMI_BRANCH:-claude/adoring-cray-26ezrk}"
SRCDIR="${1:-$HOME/Downloads}"
DIR="$HOME/tasmi-server"
OUT="$HOME/tasmi-voice"
mkdir -p "$DIR" "$OUT" && cd "$DIR"
command -v ffmpeg >/dev/null || { echo "ffmpeg is missing: brew install ffmpeg, then run this again."; exit 1; }
command -v node >/dev/null || { echo "node is missing: brew install node, then run this again."; exit 1; }
echo "Getting the latest Tasmi AI…"
TMP="$(mktemp -d)"
curl -fsSL -o "$TMP/tasmi.zip" "https://codeload.github.com/hamzakalolwala/Tasmi-AI/zip/refs/heads/$BRANCH"
unzip -q "$TMP/tasmi.zip" -d "$TMP"
SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
rm -rf site && cp -R "$SRC/site" site
cp "$SRC/server/tasmi_server.py" "$SRC/server/phonemes.py" "$SRC/server/heavy.py" "$SRC/server/heavy.json" "$SRC/server/voice_sounds.py" "$SRC/server/voice_align.js" "$SRC/server/voice_split.js" .
rm -rf "$TMP"
if [ ! -d venv ]; then echo "First time: setting up Python (a few minutes)…"; python3 -m venv venv; fi
. venv/bin/activate
python3 -m pip install -q --upgrade pip
python3 -m pip install -q torch transformers numpy coremltools
unset HF_TOKEN HUGGING_FACE_HUB_TOKEN
export HF_HUB_DISABLE_IMPLICIT_TOKEN=1
# his recordings, in order (WhatsApp names them by time)
FILES=()
while IFS= read -r f; do FILES+=("$f"); done < <(find "$SRCDIR" -maxdepth 1 -type f \( -iname 'WhatsApp Audio*.mp3' -o -iname 'WhatsApp Audio*.opus' -o -iname 'WhatsApp Audio*.m4a' \) | sort)
[ ${#FILES[@]} -gt 0 ] || { echo "No 'WhatsApp Audio…' recordings in $SRCDIR"; exit 1; }
echo "${#FILES[@]} recordings. Finding the sounds in each (finished ones are skipped)…"
caffeinate -i python3 voice_sounds.py "$OUT" "${FILES[@]}"
echo "Finding each word…"
node voice_align.js site "$OUT"
node voice_split.js site "$OUT"
echo "Done. Now run run-on-mac.sh as usual: the corrections are said in Husain's voice."
