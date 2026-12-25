// How well server/voice_*.py|js (which cut Husain's words) place a word: the same recording's QUL timings against ours.
//     node cutter.js OUT_DIR r6_67.json [r9_67.json …]      (OUT_DIR/index.json from voice_align.js, one file per recording)
const fs = require('fs'), [out, ...files] = process.argv.slice(2);
const I = JSON.parse(fs.readFileSync(out + '/index.json')).words, q = (v, p) => v.sort((a, b) => a - b)[Math.floor(p * (v.length - 1))].toFixed(2);
files.forEach((f, n) => {
  const a = JSON.parse(fs.readFileSync(f)).audio_files[0], ds = [], de = []; let all = 0, got = 0, over = 0;
  for (const v of a.verse_timings) for (const [k, b, e] of v.segments.filter(x => x.length === 3)) {
    all++; const w = I[`${v.verse_key}:${k - 1}`]; if (!w || w[0] !== n) continue;
    got++;
    // (joined words share a clip: compared only when it is this word's alone)
    const same = d => (I[`${v.verse_key}:${k - 1 + d}`] || []).slice(0, 3).join() === w.slice(0, 3).join();
    if (same(1) || same(-1)) continue;
    ds.push(Math.abs(w[1] - b / 1000)); de.push(Math.abs(w[2] - e / 1000)); if (w[2] < b / 1000 || w[1] > e / 1000) over++;
  }
  if (!ds.length) return console.log(`${f}: ${got}/${all} words found (each word is kept from one recording only: run it per recording)`);
  console.log(`${f}: ${got}/${all} words found; ${ds.length} on their own: start off by ${q(ds, 0.5)} s (90% under ${q(ds, 0.9)}), end ${q(de, 0.5)} s (${q(de, 0.9)}); elsewhere altogether: ${over}`);
});
