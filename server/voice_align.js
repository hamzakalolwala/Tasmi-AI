// Husain's voice, step 2: where each word of the Quran is said in his recordings.
//   node voice_align.js SITE_DIR OUT_DIR        (reads OUT_DIR/sounds/*.json from voice_sounds.py → OUT_DIR/index.json)
// Each recording is placed in the Quran by its sounds (10-sound pieces voted over the whole Quran's expected sounds),
// then followed with the app's own matcher (Recite.trackPh) over 12 s stretches. A word is kept only where its sounds
// were heard exactly as expected, away from the stretch's edges. index.json: {files: [...], words: {"sn:an:k": [file,
// start s, end s]}} — k the word's place in the ayah (from 0); words the phonetizer joins (idgham) share one clip.
const fs = require('fs'), path = require('path');
const [SITE, OUT] = process.argv.slice(2);
const R = require(path.resolve(SITE, 'recite.js'));

const S = [], passage = [], PH = {};
for (let sn = 1; sn <= 114; sn++) {
  const words = JSON.parse(fs.readFileSync(path.join(SITE, 'words', sn + '.json'), 'utf8'));
  PH[sn] = JSON.parse(fs.readFileSync(path.join(SITE, 'phon', sn + '.json'), 'utf8'));
  words.forEach((a, i) => { const ai = S.length; S.push({ ...a, sn, an: i + 1 }); a.d.forEach((_, k) => passage.push([ai, k])); });
}
const U = R.phUnits(S, passage, (sn, an) => PH[sn][an - 1]);
// the whole Quran's expected sounds, and the unit each sound belongs to
let Q = ''; const unitAt = [];
U.forEach((u, x) => { Q += u.forms[0]; for (let c = 0; c < u.forms[0].length; c++) unitAt.push(x); });
const G = 10, grams = new Map();
for (let c = 0; c + G <= Q.length; c++) { const g = Q.slice(c, c + G); const l = grams.get(g); if (!l) grams.set(g, [c]); else if (l.length < 40) l.push(c); }

/** where in the Quran these sounds are: the start (an index into U) with the most 10-sound pieces in place */
function locate(h) {
  const votes = new Map();
  for (let c = 0; c + G <= h.length; c += 2) {
    const l = grams.get(h.slice(c, c + G)); if (!l || l.length > 20) continue;   // (the basmala is everywhere)
    for (const q of l) { const k = Math.round((q - c) / 20); votes.set(k, (votes.get(k) || 0) + 1); }
  }
  let best = null, bv = 0;
  for (const [k, v] of votes) if (v > bv) { bv = v; best = k; }
  return bv >= 6 ? unitAt[Math.max(0, Math.min(Q.length - 1, best * 20))] : -1;
}

const files = fs.readdirSync(path.join(OUT, 'sounds')).filter(f => f.endsWith('.json')).sort();
const words = {}, fileNames = [];
let found = 0;
for (const f of files) {
  const rec = JSON.parse(fs.readFileSync(path.join(OUT, 'sounds', f), 'utf8'));
  const fi = fileNames.push(rec.file) - 1;
  const map = R.phNormIdx(rec.ph), h = map.s;
  // a sound's time: the raw sounds it came from (a long vowel is one sound here, several there)
  const t0 = k => rec.s[map.idx[k]], t1 = k => rec.e[(k + 1 < map.idx.length ? map.idx[k + 1] : rec.ph.length) - 1];
  const L = 220, STEP = 150;            // ~12 s of sounds, moving ~8 s at a time
  let pos = -1, lost = 0, here = 0;
  for (let c = 0; c < h.length; c += STEP) {
    const chunk = h.slice(c, c + L);
    if (pos < 0 || lost >= 3) { const u = locate(h.slice(c, c + 600)); if (u >= 0) { pos = U[u].wi; lost = 0; } else continue; }
    const res = R.trackPh(U, pos, chunk, c > 0, { spans: true });
    let next = -1;
    for (const sp of (res && res.spans) || []) {
      const u = U[sp.u];
      // (Husain recites right: one sound off in a longer word is the model, not him; exact ones are preferred)
      if (sp.bd > (u.forms[0].length >= 8 ? 1 : 0)) continue;
      next = Math.max(next, u.wi + u.n);
      if (sp.i < 8 && c > 0) continue;                                   // too near the stretch's edges
      if (sp.e > chunk.length - 8 && c + L < h.length) continue;
      // the model marks a sound where it starts; the voice goes on after the last one (its vowel): to the next sound
      const k0 = c + sp.i, k1 = c + sp.e - 1;
      const a = Math.max(0, k0 > 0 ? Math.max(t1(k0 - 1), t0(k0) - 0.06) : t0(k0) - 0.06);
      const b = Math.min(rec.dur, k1 + 1 < h.length ? Math.min(t0(k1 + 1) - 0.02, t1(k1) + 0.35) : t1(k1) + 0.35);
      if (b - a < 0.15 || b - a > 6) continue;
      for (let w = u.wi; w < u.wi + u.n; w++) {
        const [ai, k] = passage[w], key = `${S[ai].sn}:${S[ai].an}:${k}`;
        if (!words[key] || (words[key][3] && !sp.bd)) {
          if (!words[key]) { found++; here++; }
          words[key] = [fi, +a.toFixed(2), +b.toFixed(2), ...(sp.bd ? [1] : [])];   // (4th: one sound was off)
        }
      }
    }
    if (next > pos) { pos = next; lost = 0; } else lost++;
  }
  console.log(`${f}: ${here} new words (${found} of ${passage.length} so far)`);
}
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ files: fileNames, words }));
console.log(`index.json: ${found} of ${passage.length} words in Husain's voice`);
