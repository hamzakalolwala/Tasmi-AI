# Tasmi AI on a Mac

## On the Mac by itself (no phone)

In Terminal, paste:

```bash
curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/run-on-mac.sh | bash
```

The first time it installs Python packages and downloads the Quran model (~2.4 GB). Then Chrome opens
http://localhost:8765 — allow the microphone, choose a page, tap **Start tasmi**. The model runs on the Mac and listens
through the Mac's own microphone (site/mac.js); Google's recogniser (Chrome) listens alongside as before. Ctrl+C in
Terminal stops it; run the same line again to update. Nothing is reachable from the network (`--local`).

**Which model listens (`--ears`).** Since v30 the default is `sounds`: uabbas79/quran-phoneme-w2v-bert (MIT, 600M),
which writes the *sounds* it hears (letters, harakat, madd, ghunna) instead of guessing words. The app compares them
with the sounds the ayah should have (site/phon/N.json, from quran_transcript's phonetizer, scripts/phonemes.py) —
it never "corrects" your recitation into the real ayah the way a word model does, and a wrong haraka or a makharij
slip shows up. `--ears words` brings back the Whisper word model.

**Ahkam (v40).** The same sounds, with their times, show how long a madd or ghunna is held. The app compares it with Husain bs's
reading at your own speed (measured on his whole khatm: scripts/ahkam) and marks the word; it doesn't count as a mistake.

## Another computer (a MacBook), the Mac mini listening for it

On the Mac mini, in Terminal (stop an earlier one first with Ctrl+C):

```bash
curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/run-on-mac.sh | bash -s -- --share
```

It prints a link. Open it on the other computer in Chrome (142 or newer), on the same Wi-Fi, and click **Allow** when Chrome
asks about devices on your local network and about the microphone. The page remembers the Mac mini. Address and token can also
be typed into Settings → "Mac server". Opening `http://<the Mac mini's address>:8765` directly does not work: Chrome gives the
microphone only to https pages and to localhost.

## From any Wi-Fi (the Mac mini hosts Tasmi on the internet)
Free, through [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) (install Tailscale on the Mac mini and sign in once; visitors need nothing):

```bash
curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/run-on-mac.sh | bash -s -- --host
```

It prints a private link, `https://<this mac>.ts.net/#key=…`. The tunnel ends at port 8766, a door of its own where every request needs that key.
`--new-key` after `--host` makes a new link (the old one stops working). Ctrl+C takes Tasmi off the internet; `tailscale funnel reset` closes the tunnel too.
Tailscale's free plan is for non-commercial use.

## The Mac as the phone app's "ears"

# Tasmi AI server — the Quran model on your Mac

The phone keeps recording; every second it sends the last 8 seconds of audio to this server over your Wi-Fi, and the
server answers with what the Quran model heard. Following the recitation, mistakes and makharij stay in the app — the
Mac just gives it better, faster "ears". If the Mac doesn't answer, the phone uses its own model by itself.

## Start it (Mac mini, once per session)
Open **Terminal** and paste:

```
curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/start-mac.sh | bash
```

The first time it installs Python packages and downloads the model (a few GB — some minutes). Then it prints:

```
  In the Tasmi AI app → "Mac server", enter:
     Address:  http://192.168.1.20:8765
     Token:    1a2b3c4d
```

In the app: **Mac server** → type the Address and Token → **Test** (it shows the model and how fast it answered).
If macOS asks whether Python may accept incoming connections, choose **Allow**. Keep the Terminal window open
(the Mac stays awake while it runs); Ctrl+C stops it.

- Phone and Mac must be on the same Wi-Fi. (Away from home later: a VPN like Tailscale, or a real server.)
- Another model: `… | bash -s -- --model tarteel-ai/whisper-base-ar-quran`
- The token is kept in `~/.tasmi-server-token`; only a phone that knows it is answered.

## What runs
`tasmi_server.py` — Python standard-library HTTP server + Hugging Face Transformers on the Mac's GPU (Apple "MPS").
`POST /transcribe` (16 kHz 16-bit mono PCM, header `X-Tasmi-Token`) → `{text, ms, model, ph, lp}` (`ph` = the sounds, with `--ears sounds`; `lp` = every 40 ms frame's log-probabilities
for the app's pronunciation scoring (GOP), base64 of frames × 43 bytes, each −16·log p); `GET /health` (`ears`).

## Corrections in Husain's voice

Once, on the Mac with his recordings in `~/Downloads` (`WhatsApp Audio…mp3`; about 2 hours for 24 h of audio on an M1;
it can be stopped and run again):

```bash
curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/build-voice.sh | bash
```

`voice_sounds.py` runs the sounds model over each recording (6 s windows every 4 s, the middle 4 s kept) and keeps each
sound's start and end; `voice_align.js` places each recording in the Quran (10-sound pieces voted over the whole
Quran) and follows it with the app's own matcher (`Recite.trackPh`), keeping each word heard as expected →
`~/tasmi-voice/index.json` (`"sn:an:k": [file, start, end]`). `voice_split.js` then gives every word a clip of its own (words
said joined, like مِن رَّبِّهِۦ, shared one: 2–6 words were said for one mistake); `run-on-mac.sh` runs it by itself on an older
index, which it keeps as `index.joined.json`. The server loads it (`--voice`), `GET /voice?sn=&an=&w=`
cuts the word with ffmpeg (wav; `t=` = the token for the phone), and the page plays it on a mistake instead of the
robot voice (robot voice only for a word not found). Tested on Husary's al-Mulk 1–6: 60 of 67 words found, each clip
re-checked by the model as exactly its word.
