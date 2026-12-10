# Tasmi AI on a Mac

## On the Mac by itself (no phone)

In Terminal, paste:

```bash
curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/run-on-mac.sh | bash
```

The first time it installs Python packages and downloads the Quran model (~1.6 GB). Then Chrome opens
http://localhost:8765 — allow the microphone, choose a page, tap **Start tasmi**. The model runs on the Mac and listens
through the Mac's own microphone (site/mac.js); Google's recogniser (Chrome) listens alongside as before. Ctrl+C in
Terminal stops it; run the same line again to update. Nothing is reachable from the network (`--local`).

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
`POST /transcribe` (16 kHz 16-bit mono PCM, header `X-Tasmi-Token`) → `{text, ms, model}`; `GET /health`.
