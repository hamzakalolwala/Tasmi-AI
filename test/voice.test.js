// Husain's voice: one mistake → one word (server/voice_split.js). The recording is made up: the expected sounds, 0.1 s each.
const { test } = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const SITE = path.join(__dirname, '..', 'site'), SPLIT = path.join(__dirname, '..', 'server', 'voice_split.js');
const R = require(path.join(SITE, 'recite.js'));
const load = (d, sn) => JSON.parse(fs.readFileSync(path.join(SITE, d, sn + '.json'), 'utf8'));

/** ayat said one after the other in one recording, indexed as voice_align.js does: joined words share a clip */
function recording(list) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-')); fs.mkdirSync(path.join(out, 'sounds'));
  let ph = ''; const words = {}, first = {};
  for (const [sn, an] of list) {
    const a = load('words', sn)[an - 1], P = load('phon', sn)[an - 1], S = [{ ...a, sn, an }];
    for (const u of R.phUnits(S, a.d.map((_, k) => [0, k]), () => P)) {
      const t0 = ph.length / 10; ph += u.forms[0];
      for (let k = u.wi; k < u.wi + u.n; k++) { words[`${sn}:${an}:${k}`] = [0, +t0.toFixed(2), +(ph.length / 10).toFixed(2)]; first[`${sn}:${an}:${k}`] = u; }
    }
  }
  fs.writeFileSync(path.join(out, 'sounds', '000.json'), JSON.stringify({ file: 'a.mp3', dur: ph.length / 10, ph, s: [...ph].map((_, i) => i / 10), e: [...ph].map((_, i) => (i + 1) / 10) }));
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ files: ['a.mp3'], words }));
  const run = () => execFileSync(process.execPath, [SPLIT, SITE, out], { encoding: 'utf8' });
  return { out, ph, words, first, run, read: f => JSON.parse(fs.readFileSync(path.join(out, f || 'index.json'), 'utf8')) };
}

test('Husain\'s voice: joined words are cut into a clip each; a second run changes nothing; the old index is kept', () => {
  const r = recording([[67, 1], [67, 3], [2, 280]]); r.run(); const x = r.read();
  assert.strictEqual(x.v, 2);
  const said = k => { const [, a, b] = x.words[k]; return r.ph.slice(Math.round(a * 10), Math.round(b * 10)); };
  const shared = Object.keys(r.words).filter(k => r.first[k].n > 1); assert.ok(shared.length >= 10, 'there are joined words here: ' + shared.length);
  for (const k of Object.keys(r.words)) {
    const [sn, an, w] = k.split(':').map(Number), p = x.words[k], q = x.words[`${sn}:${an}:${w + 1}`];
    assert.ok(p, k + ' has a clip'); if (q) assert.ok(Math.min(p[2], q[2]) - Math.max(p[1], q[1]) <= 0.1, `${k} and the next word: two clips (${p} / ${q})`);
  }
  assert.match(said('2:280:3'), /^عُسرَة?/); assert.doesNotMatch(said('2:280:3'), /ظِ/);       // عُسۡرَةٖ | فَنَظِرَةٌ
  assert.match(said('2:280:4'), /^فَنَظِرَ/);
  const before = fs.readFileSync(path.join(r.out, 'index.json'), 'utf8');
  assert.match(r.run(), /already/); assert.strictEqual(fs.readFileSync(path.join(r.out, 'index.json'), 'utf8'), before);
  assert.deepStrictEqual(r.read('index.joined.json').words, r.words);
  fs.rmSync(r.out, { recursive: true });
});

test('Husain\'s voice: a ن melted into the next word → the word as he says it elsewhere; for ahkam the place itself with the held sound', () => {
  // مِّن رَّبِّهِۦ 2:275 is said مِرَّبِّهِۦ; in مِن قَبۡلِكَ 2:4 the ن is heard
  const r = recording([[2, 275], [2, 4]]); r.run(); const x = r.read(), w = load('words', 2)[274].d;
  const bare = t => (t || '').replace(/[^\u0621-\u064A]/g, ''), min = w.findIndex((t, k) => bare(t) === 'من' && bare(w[k + 1]) === 'ربه'); assert.ok(min > 0);
  const own = r.words[`2:275:${min}`], c = x.words[`2:275:${min}`];
  assert.ok(c[1] >= own[2] || c[2] <= own[1], 'taken from another place: ' + c);
  const said = r.ph.slice(Math.round(c[1] * 10), Math.round(c[2] * 10)); assert.match(said, /^مِ/); assert.match(said, /[نںم]/);
  const h = x.held[`2:275:${min}`]; assert.ok(h && h[1] >= own[1] && h[2] <= own[2], 'in its own place for ahkam: ' + h);
  fs.rmSync(r.out, { recursive: true });
});
