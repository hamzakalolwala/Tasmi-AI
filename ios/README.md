# iPhone test app

Answers one question: can an iPhone run the Mac mini's Quran model **by itself**, fast enough and as exactly? It is not Tasmi for iPhone.

It opens the sounds model (the same Core ML file as the Mac's server) in full (~1.2 GB) and compressed (~0.6 GB), on the Neural Engine, the
graphics chip and the processor, and shows for each:
- how long one check of 6 s of recitation takes (the Mac mini M1: 270 ms; 300 ms keeps up with a check every 0.3 s, 500 ms is good enough),
- which chip Core ML planned the work for, and the phone's heat,
- on the Neural Engine: how many known mistakes `site/recite.js` catches from what the phone heard (wrong and skipped words cut into
  al-Husary and al-Minshawy, al-Mulk; fetched from quran.com's audio server, not in the repo), and how often it stops wrongly.

## On a Mac with Xcode
```bash
curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/ios/iphone-test.sh | bash
```
Then in Xcode: TasmiPhoneTest → Signing & Capabilities → Team (a free Apple Account works; the app then runs for 7 days), choose the iPhone, ▶.

## Files
- `prepare.py` makes `TasmiPhoneTest/Data` (models, feature tables, the word engine). `small()`: every weight one of 256 levels.
- `Model.swift` features + Core ML, `Clips.swift` the recitations, `judge.js` the tracker, `Bench.swift` the test, `App.swift` the screen.
- `check/main.swift`: the same code on a Mac; `.github/workflows/iphone-test.yml` runs it, builds the app and starts it in the simulator.
