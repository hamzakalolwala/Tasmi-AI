# How a reciter holds each hukm

Where the numbers of `HUSAIN` in site/recite.js come from. Needs the sounds of his recordings with their times
(`~/tasmi-voice/sounds`, written by server/build-voice.sh on the Mac; not in the repo).

1. `node measure.js ../../site SOUNDS_DIR rows.jsonl` — every held sound: where, how long, and the beat around it (one consonant +
   haraka at that speed). `… k n` for part k of n.
2. `node table.js ../../site rows.jsonl` — per rule: how many beats (1% … 99%)
3. `node khatm.js ../../site SOUNDS_DIR rows.jsonl out.json 0.9 0 4` — the same recordings through the app's tracker as live windows
   (part 0 of 4): a reciter whose lengths these are should get next to no marks (Husain: 2 in 19,923 places, 24 h)
