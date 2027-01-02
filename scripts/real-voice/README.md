# Real-voice mistake tests

Mistakes cut into real recitations with QUL's word timings (https://qul.tarteel.ai, served by quran.com's public API):
a word replaced by another word in the same voice ("wrong"), a word cut out ("skip"), and the same clip untouched
("clean": any stop is a false one). The audio and timings are not in the repo — check each reciter's licence.

1. `curl "https://api.qurancdn.com/api/qdc/audio/reciters/6/audio_files?chapter=67&segments=true" -o r6_67.json` (6 = Husary,
   9 = Minshawy murattal) and its `audio_url` → `audio/r6_67.mp3`
2. `node cases.js ../../site 15 r6_67.json r9_67.json > cases.json`
3. On the Mac: `python -I windows.py SERVER_DIR cases.json audio out.jsonl` (what the model hears, 6 s windows every 0.3 s)
4. `node replay.js ../../site out.jsonl --list` (only this step after a change to recite.js)

`cutter.js`: Husain's word cutter (server/voice_*) against QUL's timings on the same recording.
