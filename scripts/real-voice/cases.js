// Real-voice mistake tests, step 1: which clips to cut. Word timings: QUL (Tarteel) / quran.com, e.g.
//   curl "https://api.qurancdn.com/api/qdc/audio/reciters/6/audio_files?chapter=67&segments=true" -o r6_67.json
//     [SEED=8] node cases.js SITE N r6_67.json [r9_67.json …] > cases.json
// N clips per kind and recording: "wrong" (a word replaced by another word of the surah, same voice), "skip" (a word
// cut out), "clean" (the same clip untouched: any stop is a false one).
const fs = require('fs'), path = require('path');
const [site, N, ...files] = process.argv.slice(2);
const R = require(path.resolve(site, 'recite.js'));
let seed = +process.env.SEED || 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const out = [];
for (const f of files) {
  const a = JSON.parse(fs.readFileSync(f)).audio_files[0], sn = a.chapter_id;
  const W = JSON.parse(fs.readFileSync(path.join(site, 'words', sn + '.json')));
  const words = [], ayat = [];
  a.verse_timings.forEach((v, i) => {
    const s = v.segments.filter(x => x.length === 3);
    if (s.length !== W[i].d.length) return;          // (a repeated or missing word: timings can't be trusted)
    ayat.push(i);
    s.forEach(([k, b, e], x) => words.push({ an: i + 1, k: k - 1, b: b / 1000, e: (s[x + 1] ? s[x + 1][1] : e) / 1000, i: [].concat(W[i].i[k - 1]).join(' ') }));
  });
  const fit = words.filter(w => W[w.an - 1].d.length >= 6 && w.k >= 2 && w.k <= W[w.an - 1].d.length - 3 && R.norm(w.i).length >= 3);
  const picked = new Set();
  while (picked.size < Math.min(+N, fit.length)) picked.add(fit[Math.floor(rnd() * fit.length)]);
  for (const w of picked) {
    const from = words.find(x => x.an === w.an && x.k === 0).b, to = Math.min(w.e + 10, a.duration / 1000);
    let o; do o = words[Math.floor(rnd() * words.length)]; while (R.norm(o.i).length < 3 || R.lev(R.norm(o.i), R.norm(w.i)) < 3);
    const base = { src: path.basename(f, '.json'), url: a.audio_url, sn, an: w.an, k: w.k, word: W[w.an - 1].d[w.k] };
    out.push({ ...base, kind: 'clean', cut: [[from, to]] });
    // `at`: when the mistake can first be known — the wrong word is over / the next word is over — in the clip
    const next = words[words.indexOf(w) + 1];
    out.push({ ...base, kind: 'wrong', said: o.i, cut: [[from, w.b], [o.b, o.e], [w.e, to]], at: w.b - from + o.e - o.b });
    out.push({ ...base, kind: 'skip', cut: [[from, w.b], [w.e, to]], at: w.b - from + next.e - next.b });
  }
}
process.stdout.write(JSON.stringify(out));
