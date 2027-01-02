// Real-voice mistake tests, step 3: the clips' windows through the tracker, as app.js does.
//     node replay.js SITE out.jsonl [--list] [--lag 0.35]     (lag: the time a check takes, added to every stop)
const fs = require('fs'), path = require('path');
const [site, file] = process.argv.slice(2), list = process.argv.includes('--list');
const lag = process.argv.includes('--lag') ? +process.argv[process.argv.indexOf('--lag') + 1] : 0.35;
const R = require(path.resolve(site, 'recite.js')), cache = {}, sum = {}; let badCut = 0;
const load = sn => cache[sn] || (cache[sn] = (() => {
  const S = JSON.parse(fs.readFileSync(path.join(site, 'words', sn + '.json'))).map((a, i) => ({ ...a, sn, an: i + 1 }));
  const PH = JSON.parse(fs.readFileSync(path.join(site, 'phon', sn + '.json'))), P = [];
  S.forEach((a, ai) => a.d.forEach((_, k) => P.push([ai, k])));
  return { S, P, T: R.tokens(S, P), U: R.phUnits(S, P, (s, an) => PH[an - 1]) };
})());
for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
  const c = JSON.parse(line), { S, P, T, U } = load(c.sn), first = P.findIndex(([ai]) => ai === c.an - 1), wi = first + c.k;
  // QUL's timing is off for a few words: the word cut out is still heard — not a mistake, left out
  const cons = x => x.replace(/[أإآؤئ]/g, 'ء').replace(/[^ء-غف-ي]|[اويىة]/g, ''), gone = cons([].concat(S[c.an - 1].i[c.k]).join(''));
  if (c.kind !== 'clean' && gone.length >= 2 && c.win.some(([t, ph]) => t > c.at - 0.6 && t < c.at + 1.5 && cons(R.phNorm(ph).replace(/(.)\1/g, '$1')).slice(-9).includes(gone))) { badCut++; if (list) console.log('bad cut:', c.src, c.kind, `${c.sn}:${c.an}`, c.word); continue; }
  const qt = R.tracker(T, P.length, { ph: U, makharij: true });
  let pos = first, hit = null; const falses = [];
  for (const [t, ph, lp, full] of c.win) {
    let r = qt.feed(pos, ph, !!full, t, lp); pos = r.pos;
    if (!r.stop) continue;
    const w = r.stop.wi, near = c.kind !== 'clean' && w >= wi - 1 && w <= wi + 1;
    if (near) { hit = { t: t + lag - c.at, kind: r.stop.kind }; break; }   // (joined words: a neighbour in the same unit)
    falses.push(`${S[P[w][0]].d[P[w][1]]} (${r.stop.kind}, heard ${r.stop.heard || '—'}) at ${t}s`);
    qt.accept(w); pos = w + 1;
  }
  const s = sum[`${c.src} ${c.kind}`] || (sum[`${c.src} ${c.kind}`] = { n: 0, hit: 0, ts: [], falses: 0 });
  s.n++; s.falses += falses.length; if (hit) { s.hit++; s.ts.push(hit.t); }
  if (list && (falses.length || (c.kind !== 'clean' && !hit))) console.log(c.src, c.kind, `${c.sn}:${c.an}`, c.word, c.said ? `→ ${c.said}` : '', hit ? '' : c.kind === 'clean' ? '' : 'MISSED', falses.join('; '));
}
for (const [k, s] of Object.entries(sum)) {
  const q = p => s.ts.length ? s.ts.sort((a, b) => a - b)[Math.min(s.ts.length - 1, Math.floor(p * s.ts.length))].toFixed(1) : '—';
  console.log(k.padEnd(18), k.endsWith('clean') ? `${s.n} clips` : `caught ${s.hit}/${s.n}, after it: median ${q(0.5)} s, p90 ${q(0.9)} s`, `| false stops ${s.falses}`);
}
if (badCut) console.log(`(${badCut} clips left out: the word cut out is still heard)`);
