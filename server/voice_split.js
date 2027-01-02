// Husain's voice, step 3: every word gets a clip of its own (Hamza: "only the word which I made the mistake for").
//   node voice_split.js SITE_DIR OUT_DIR      (OUT_DIR/index.json from voice_align.js + OUT_DIR/sounds → index.json, v: 2; seconds)
// voice_align.js gives words the phonetizer joins (مِن رَّبِّهِۦ, شَىۡءٖ قَدِيرٞ) one clip together: 2–6 words were said for one mistake.
// Here such a clip is cut where each word's first letter begins. Where two words melt into one sound (idgham: the ن is not
// said), the same word said on its own elsewhere is taken, the nearest one; if there is none, the shared sound is cut in its
// middle. Words that were not found at all are taken from elsewhere the same way. `held` keeps, for a correction of ahkam, the
// melted words where they stand, with the whole shared sound (the ghunna of an idgham can't be heard in the word from elsewhere).
const fs = require('fs'), path = require('path');
const [SITE, OUT] = process.argv.slice(2);
const R = require(path.resolve(SITE, 'recite.js'));
const FILE = path.join(OUT, 'index.json'), I = JSON.parse(fs.readFileSync(FILE, 'utf8'));
if (I.v >= 2) { console.log('index.json: every word has its own clip already'); process.exit(0); }

const S = [], passage = [], PH = {};
for (let sn = 1; sn <= 114; sn++) {
  const w = JSON.parse(fs.readFileSync(path.join(SITE, 'words', sn + '.json'), 'utf8'));
  PH[sn] = JSON.parse(fs.readFileSync(path.join(SITE, 'phon', sn + '.json'), 'utf8'));
  w.forEach((a, i) => { const ai = S.length; S.push({ ...a, sn, an: i + 1 }); a.d.forEach((_, k) => passage.push([ai, k])); });
}
const U = R.phUnits(S, passage, (sn, an) => PH[sn][an - 1]);
const keyOf = w => { const [ai, k] = passage[w]; return `${S[ai].sn}:${S[ai].an}:${k}`; }, textOf = w => { const [ai, k] = passage[w]; return S[ai].d[k]; };

/** the word's letters and harakat, without what its neighbours change (signs, sukoon, a joined first letter's tashdeed) */
const plain = (t, madd) => t.normalize('NFD').replace(/[\u06D6-\u06E4\u06E7-\u06ED\u0640\u0652]/g, '').replace(madd ? /^$/ : /\u0653/g, '')
  .replace(/\u08F0/g, '\u064B').replace(/\u08F1/g, '\u064C').replace(/\u08F2/g, '\u064D')
  .replace(/^(.)([\u064B-\u0650]?)\u0651([\u064B-\u0650]?)/, '$1$2$3').trim();
const endsInNoon = t => /(\u0646|[\u064B-\u064D][\u0627\u0649]?)$/.test(plain(t));

const recs = I.files.map((f, i) => {                        // each recording's sounds, as the app reads them, with their times
  const p = path.join(OUT, 'sounds', String(i).padStart(3, '0') + '.json'); if (!fs.existsSync(p)) return null;
  const rec = JSON.parse(fs.readFileSync(p, 'utf8')); if (rec.file !== f) return null;
  const map = R.phNormIdx(rec.ph), n = map.idx.length;
  return { h: map.s, n, t0: k => rec.s[map.idx[k]], t1: k => rec.e[(k + 1 < n ? map.idx[k + 1] : rec.ph.length) - 1] };
});
/** the first sound that starts at t or later */
const from = (r, t) => { let a = 0, b = r.n; while (a < b) { const m = (a + b) >> 1; if (r.t0(m) < t) a = m + 1; else b = m; } return a; };

// how long before its first sound a clip starts (s): earlier, the end of the word before it is heard too
const LEAD = +(process.env.LEAD || 0.02);
const words = {}, melted = {}, held = {}, places = new Map(); let cut = 0, elsewhere = 0, halved = 0;
for (const u of U) {
  const x = I.words[keyOf(u.wi)];
  if (!x) continue;
  const r = recs[x[0]];
  if (u.n === 1) { const k = r ? from(r, x[1] - 0.015) : 0; words[keyOf(u.wi)] = r && k ? [x[0], Math.max(x[1], +(r.t0(k) - LEAD).toFixed(2)), ...x.slice(2)] : x; continue; }
  if (!r) continue;
  const k0 = from(r, x[1] - 0.015), k1 = from(r, x[2] + 0.005) - 1, h = r.h.slice(k0, k1 + 1); if (k1 <= k0) continue;
  for (const [w, b, e] of R.phWords(u, h) || []) {
    if (e <= b) continue;
    const p = k0 + b, q = k0 + e - 1, inA = b > 0, inB = q < k1;
    const oneA = inA && r.h[p - 1] === r.h[p], oneB = inB && r.h[q] === r.h[q + 1];
    // (its ن isn't heard, or it begins with its neighbour's: not how the word sounds on its own)
    const meltB = oneB || (inB && endsInNoon(textOf(w)) && !/[نم]$/.test(r.h.slice(p, q + 1))), meltA = oneA;
    const t0 = !inA ? (k0 ? Math.max(x[1], r.t0(k0) - LEAD) : x[1]) : oneA ? (r.t0(p - 1) + r.t1(p)) / 2 : Math.max(r.t1(p - 1), r.t0(p) - LEAD);
    const t1 = !inB ? x[2] : oneB ? (r.t0(q) + r.t1(q + 1)) / 2 : Math.min(r.t0(q + 1) - 0.02, r.t1(q) + 0.35);
    if (t1 - t0 < 0.12) continue;
    const c = [x[0], +t0.toFixed(2), +t1.toFixed(2), ...(x[3] ? [1] : [])];
    if (meltA || meltB) melted[keyOf(w)] = c; else { words[keyOf(w)] = c; cut++; }
    if (oneB) held[keyOf(w)] = [x[0], c[1], +Math.min(r.t1(q + 1) + 0.05, q + 2 < r.n ? r.t0(q + 2) - 0.02 : 1e9).toFixed(2)];
  }
}
passage.forEach((_, w) => {
  const x = words[keyOf(w)]; if (!x || x[3]) return;
  for (const p of new Set([plain(textOf(w), true), plain(textOf(w))])) { if (!places.has(p)) places.set(p, []); places.get(p).push([w, x]); }
});
// (the ones he draws out, at a stop or on a long madd, are left out: not longer than 1.3 times the middle one)
for (const [p, l] of places) {
  const d = l.map(([, x]) => x[2] - x[1]).sort((a, b) => a - b), top = 1.3 * d[Math.floor((d.length - 1) / 2)];
  places.set(p, l.filter(([, x]) => x[2] - x[1] <= top));
}
passage.forEach((_, w) => {
  const key = keyOf(w); if (words[key]) return;
  const l = places.get(plain(textOf(w), true)) || places.get(plain(textOf(w)));   // (written with the same madd, if there is one)
  if (l) { words[key] = l.reduce((m, x) => (Math.abs(x[0] - w) < Math.abs(m[0] - w) ? x : m))[1]; elsewhere++; }
  else if (melted[key]) { words[key] = melted[key]; halved++; }
});
if (!fs.existsSync(path.join(OUT, 'index.joined.json'))) fs.copyFileSync(FILE, path.join(OUT, 'index.joined.json'));
// (whole or not at all: the server may be reading it)
fs.writeFileSync(FILE + '.tmp', JSON.stringify({ v: 2, files: I.files, words, held })); fs.renameSync(FILE + '.tmp', FILE);
console.log(`Husain's voice: ${Object.keys(words).length} of ${passage.length} words, each on its own (${cut} cut out of joined words, ${elsewhere} from where he says the word elsewhere, ${halved} cut inside a shared sound)`);
