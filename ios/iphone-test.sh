#!/bin/bash
# The iPhone test app, made ready on a Mac with Xcode (ios/README.md). In Terminal:
#   curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/ios/iphone-test.sh | bash
# Downloads the app's code, makes the model for the iPhone, and opens it in Xcode. Nothing is installed on the iPhone by this.
set -e
BRANCH="${TASMI_BRANCH:-claude/adoring-cray-26ezrk}"
DIR="$HOME/tasmi-iphone"
if [ ! -d /Applications/Xcode.app ]; then
  echo; echo "Xcode is not installed on this Mac yet. Its page in the App Store opens now: click Get, and wait until it is installed."
  echo "Open Xcode once, accept its questions, and tick iOS if it asks. Then paste the same line here again."
  open "macappstore://apps.apple.com/app/id497799835" </dev/null 2>/dev/null || true; exit 1
fi
free=$(df -g "$HOME" | awk 'NR==2 {print $4}')
if [ "${free:-99}" -lt 12 ]; then echo; echo "This Mac has only $free GB free. The test needs about 12 GB. Free some space, then paste the same line again."; exit 1; fi
mkdir -p "$DIR" && cd "$DIR"
echo "Getting the test app…"
TMP="$(mktemp -d)"
curl -fsSL -o "$TMP/tasmi.zip" "https://codeload.github.com/hamzakalolwala/Tasmi-AI/zip/refs/heads/$BRANCH"
unzip -q "$TMP/tasmi.zip" -d "$TMP"
SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -1)"
mkdir -p models; for m in Full Small; do if [ -d "app/TasmiPhoneTest/Data/$m.mlpackage" ]; then rm -rf "models/$m.mlpackage"; mv "app/TasmiPhoneTest/Data/$m.mlpackage" models/; fi; done
rm -rf app server site && cp -R "$SRC/ios" app && cp -R "$SRC/server" server && cp -R "$SRC/site" site && rm -rf "$TMP"
for m in Full Small; do if [ -d "models/$m.mlpackage" ]; then mv "models/$m.mlpackage" app/TasmiPhoneTest/Data/; fi; done
# a name of its own for this Mac's copy (Apple wants every app's to be different)
[ -f id ] || uuidgen | tr 'A-Z' 'a-z' | cut -c1-8 > id
sed -i '' "s/ai\.tasmi\.phonetest/ai.tasmi.phonetest.t$(cat id)/" app/TasmiPhoneTest.xcodeproj/project.pbxproj
# the Python of Tasmi's server if it is on this Mac, or one of its own
if [ -x "$HOME/tasmi-server/venv/bin/python3" ] && "$HOME/tasmi-server/venv/bin/python3" -c 'import torch, transformers, coremltools' </dev/null 2>/dev/null; then PY="$HOME/tasmi-server/venv/bin/python3"
else
  echo "First time: setting up Python and getting the model (this can take 10 minutes or more)…"
  [ -d venv ] || python3 -m venv venv
  PY="$DIR/venv/bin/python3"; "$PY" -m pip install -q --upgrade pip </dev/null; "$PY" -m pip install -q torch transformers numpy coremltools </dev/null
fi
unset HF_TOKEN HUGGING_FACE_HUB_TOKEN; export HF_HUB_DISABLE_IMPLICIT_TOKEN=1
"$PY" -I app/prepare.py server site app/TasmiPhoneTest/Data </dev/null
echo; echo "READY. Xcode opens now with the test app."
echo "Connect the iPhone with the cable, and go on with the steps in Xcode."
open -a Xcode "$DIR/app/TasmiPhoneTest.xcodeproj" </dev/null
