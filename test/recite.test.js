// Word engine tests: node --test test/recite.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const R = require('../site/recite.js');

const cache = {};
const surah = n => cache[n] || (cache[n] = JSON.parse(fs.readFileSync(path.join(__dirname, '../site/words', n + '.json'), 'utf8')).map((a, i) => ({ ...a, sn: n, an: i + 1 })));
function passageOf(sn, from, to) {
  const S = surah(sn).slice(from - 1, to), passage = [];
  S.forEach((a, ai) => a.d.forEach((_, k) => passage.push([ai, k])));
  return { S, passage, T: R.tokens(S, passage) };
}
// what speech recognition would write for display words a..b-1 (plain spelling, no harakat)
const spoken = (P, a, b) => P.passage.slice(a, b).flatMap(([ai, k]) => [].concat(P.S[ai].i[k])).join(' ');
const step = (P, pos, heard, final = true) => R.decide(R.assess(P.T, P.passage, pos, heard), P.passage, P.T, final);
const ayahStart = (P, an) => P.passage.findIndex(([ai, k]) => P.S[ai].an === an && k === 0);

test('perfect recitation of an ayah → move on, no stop', () => {
  const P = passageOf(2, 1, 5), s = ayahStart(P, 3), e = ayahStart(P, 4);
  assert.deepStrictEqual(step(P, s, spoken(P, s, e)), { commit: e });
});
test('THE BUG: wrong word in the middle of an ayah → stop on that word (not the ayah start)', () => {
  const P = passageOf(2, 1, 5), s = ayahStart(P, 2);
  const h = spoken(P, s, s + 7).split(' '); h[3] = 'شك';               // لا شك instead of لا ريب
  assert.deepStrictEqual(step(P, s, h.join(' ')), { stop: s + 3, kind: 'wr', heard: 'شك' });
});
test('…and caught early, while still reciting, once three more words are heard', () => {
  const P = passageOf(2, 1, 5), s = ayahStart(P, 2);
  const h = spoken(P, s, s + 9).split(' '); h[3] = 'شك';
  assert.deepStrictEqual(step(P, s, h.slice(0, 6).join(' '), false), { none: true });      // two words after it: Chrome may still rewrite
  assert.strictEqual(step(P, s, h.slice(0, 7).join(' '), false).stop, s + 3);              // three words after it
});
test('after a correction, carrying on from the corrected word works', () => {
  const P = passageOf(2, 1, 5), s = ayahStart(P, 2), e = ayahStart(P, 3);
  assert.deepStrictEqual(step(P, s + 3, spoken(P, s + 3, e)), { commit: e });
});
test('after a correction, starting the ayah again from the beginning works (no loop, no stop)', () => {
  const P = passageOf(2, 1, 5), s = ayahStart(P, 4), e = ayahStart(P, 5);
  const r = R.assess(P.T, P.passage, s + 6, spoken(P, s, e));
  assert.strictEqual(r.a, s);
  assert.deepStrictEqual(R.decide(r, P.passage, P.T, true), { commit: e });
});
test('skipped word → stop on the skipped word', () => {
  const P = passageOf(36, 1, 12), s = ayahStart(P, 9), e = ayahStart(P, 10);
  const h = spoken(P, s, e).split(' '); h.splice(3, 1);
  const d = step(P, s, h.join(' '));
  assert.deepStrictEqual([d.stop, d.kind], [s + 3, 'ms']);
});
test('wrong last word of a phrase → stop on it', () => {
  const P = passageOf(67, 1, 3);
  const h = spoken(P, 0, 6).split(' '); h[5] = 'الأرض';
  const d = step(P, 0, h.join(' '));
  assert.strictEqual(d.stop, 5);
});
test('repeating the last few words is not a mistake', () => {
  const P = passageOf(1, 1, 7);
  assert.deepStrictEqual(step(P, 0, spoken(P, 0, 8) + ' ' + spoken(P, 5, 8)), { commit: 8 });
});
test('يَٰٓأَيُّهَا heard as two words "يا أيها" counts as one correct word', () => {
  const P = passageOf(2, 21, 21);
  assert.deepStrictEqual(step(P, 0, 'يا أيها الناس اعبدوا ربكم'), { commit: 4 });   // 5 spoken words = 4 mushaf words
});
test('huroof muqatta\'at: "الم", "ألف لام ميم" or nothing at all are all fine', () => {
  const P = passageOf(2, 1, 2), rest = spoken(P, 1, 5);
  for (const m of ['الم', 'ألف لام ميم', '']) assert.deepStrictEqual(step(P, 0, (m + ' ' + rest).trim()), { commit: 5 }, m);
});
test('spelling the recogniser may use (ة/ه, hamza seats, missing alef) still matches', () => {
  const P = passageOf(2, 3, 3);
  assert.deepStrictEqual(step(P, 0, 'الذين يومنون بالغيب ويقيمون الصلاه ومما رزقنهم ينفقون'), { commit: 8 });
});
test('basmala, isti\'adha and "sadaqallahul azim" are recognised', () => {
  assert.ok(R.isPreamble('بسم الله الرحمن الرحيم'));
  assert.ok(R.isPreamble('أعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم'));
  assert.ok(R.isPreamble('صدق الله العظيم'));
  assert.ok(!R.isPreamble('ذلك الكتاب لا ريب فيه'));
});

// ---------- stress: random places in the whole Quran ----------
let seed = 99; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function randomChunk() {
  for (;;) {
    const sn = 1 + Math.floor(rnd() * 114), n = surah(sn).length, a = 1 + Math.floor(rnd() * n), P = passageOf(sn, a, Math.min(n, a + 2));
    if (P.passage.length < 8) continue;
    const s = Math.floor(rnd() * (P.passage.length - 7)), e = Math.min(P.passage.length, s + 6 + Math.floor(rnd() * 8));
    return { P, s, e, sn };
  }
}
const DISTRACT = ['الكتاب', 'السماء', 'قالوا', 'يعلمون', 'الأرض', 'رسول', 'كانوا', 'شيء'];
for (const [kind, min] of [['perfect', 1], ['wrong', 0.96], ['skip', 0.96]]) {
  test(`stress: 400 random phrases from all 114 surahs, ${kind} → right decision ≥ ${min * 100}%`, () => {
    let good = 0; const bad = [];
    for (let t = 0; t < 400; t++) {
      const { P, s, e, sn } = randomChunk();
      const w = []; for (let i = s; i < e; i++) w.push([].concat(P.S[P.passage[i][0]].i[P.passage[i][1]]));
      const k = 1 + Math.floor(rnd() * (e - s - 3));                    // not first or the last two words
      if (P.T.some(x => x.wi === s + k && x.free)) { t--; continue; }
      if (kind === 'wrong') { const d = DISTRACT.find(x => !w.flat().some(y => R.same(R.norm(x), R.norm(y)))); w[k] = [d]; }
      if (kind === 'skip') { if (w[k].some(x => w.some((y, j) => j !== k && y.some(z => R.same(R.norm(x), R.norm(z)))))) { t--; continue; } w.splice(k, 1); }
      const d = step(P, s, w.flat().join(' '));
      const ok = kind === 'perfect' ? d.commit === e : d.stop === s + k;
      if (ok) good++; else if (bad.length < 4) bad.push({ sn, kind, k, d, words: w.flat().join(' ') });
    }
    console.log(`    ${kind}: ${(good / 4).toFixed(1)}%`);
    assert.ok(good / 400 >= min, JSON.stringify(bad, null, 1));
  });
}

test('a basmala said in the same breath as the first words is taken off before matching', () => {
  assert.strictEqual(R.withoutPreamble('بسم الله الرحمن الرحيم قل أعوذ برب الفلق'), 'قل أعوذ برب الفلق');
  assert.strictEqual(R.withoutPreamble('قل هو الله أحد'), 'قل هو الله أحد');
  assert.strictEqual(R.withoutPreamble('أعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم الحمد لله'), 'الحمد لله');
});

test('a different word that looks similar is a mistake (بالقلب for بالغيب, يعلمون for يعملون)', () => {
  const P = passageOf(2, 3, 3);
  assert.strictEqual(step(P, 0, 'الذين يؤمنون بالقلب ويقيمون الصلاة ومما رزقناهم ينفقون').stop, 2);
  assert.strictEqual(R.same(R.norm('يعلمون'), R.norm('يعملون')), false);
  assert.strictEqual(R.same(R.norm('الصلاه'), R.norm('الصلوة')), true);   // spelling only
});

// ---------- what speech recognition really writes: none of this is a mistake ----------
const ok = (P, heard, commit) => assert.deepStrictEqual(step(P, 0, heard), { commit }, heard);
test('a held madd (الرحيييم) is the same word', () => ok(passageOf(1, 1, 1), 'بسم الله الرحمن الرحيييم', 4));
test('filler sounds (آآ، امم) are ignored', () => {
  ok(passageOf(112, 1, 1), 'قل هو آآ الله أحد', 4);
  ok(passageOf(112, 1, 1), 'قل هو الله أحد امم', 4);
});
test('a detached و (و قال) and a word merged with the next one (وماأدراك) still match', () => {
  ok(passageOf(77, 8, 9), 'فإذا النجوم طمست و إذا السماء فرجت', 6);
  ok(passageOf(101, 3, 3), 'وماأدراك ما القارعة', 4);
});
test('digits written for a number word match it', () => ok(passageOf(112, 1, 1), 'قل هو الله ١', 4));
test('saying a few words twice in a row is not a mistake', () => ok(passageOf(93, 9, 9), 'فأما اليتيم فلا تقهر فلا تقهر', 4));
test('…but a passage that itself repeats words still needs both copies', () => {
  const P = passageOf(94, 5, 6);
  ok(P, spoken(P, 0, P.passage.length), P.passage.length);
});
test('real mistakes stay mistakes: عن/إن, قل/كل, a different word with the same letters', () => {
  assert.strictEqual(R.same(R.norm('عن'), R.norm('إن')), false);
  assert.strictEqual(R.same(R.norm('قل'), R.norm('كل')), false);
  assert.strictEqual(R.same(R.norm('يعلمون'), R.norm('يعملون')), false);
  const P = passageOf(112, 1, 1);
  assert.strictEqual(step(P, 0, 'كل هو الله أحد').stop, 0);
});

test('every ayah of the whole Quran, recited correctly, is never stopped (final and interim)', () => {
  const bad = [];
  for (let sn = 1; sn <= 114; sn++) {
    const n = surah(sn).length;
    for (let an = 1; an <= n; an += 3) {                       // 3 ayat at a time, as one passage
      const P = passageOf(sn, an, Math.min(n, an + 2));
      let pos = 0;
      for (const [ai] of P.S.entries()) {
        const s = P.passage.findIndex(([x]) => x === ai), e = P.passage.findIndex(([x]) => x > ai), end = e < 0 ? P.passage.length : e;
        const text = spoken(P, s, end), w = text.split(' ');
        for (let k = 1; k < w.length; k++) { const d = step(P, pos, w.slice(0, k).join(' '), false); if (d.stop != null) { bad.push(`${sn}:${an + ai} interim @${d.stop}`); break; } }
        const d = step(P, pos, text);
        if (d.commit !== end) { bad.push(`${sn}:${an + ai} ${JSON.stringify(d)}`); pos = end; } else pos = d.commit;
      }
    }
  }
  assert.deepStrictEqual(bad, []);
});

test('just after a microphone restart, 1–2 missing words at the start of the phrase are not a skip — anything else still is', () => {
  const P = passageOf(2, 2, 5), s = ayahStart(P, 4), e = ayahStart(P, 5), w = spoken(P, s, e).split(' ');
  const soft = (heard, opts) => R.decide(R.assess(P.T, P.passage, s, heard), P.passage, P.T, true, opts);
  assert.deepStrictEqual(soft(w.slice(1).join(' '), { softStart: true }), { commit: e, soft: s });       // first word lost
  assert.deepStrictEqual(soft(w.slice(2).join(' '), { softStart: true }), { commit: e, soft: s });       // two lost
  assert.strictEqual(soft(w.slice(1).join(' ')).stop, s, 'no restart just before: a real skip');
  const mid = [...w]; mid.splice(4, 1);
  assert.strictEqual(soft(mid.join(' '), { softStart: true }).stop, s + 4, 'a skip later in the phrase is still a skip');
  const wrong = [...w]; wrong[0] = 'والكتاب';
  assert.strictEqual(soft(wrong.join(' '), { softStart: true }).stop, s, 'a wrong first word is still wrong');
});

test('a word the Quran model heard said right is not a mistake (Google misheard it)', () => {
  const P = passageOf(2, 2, 2), w = spoken(P, 0, P.passage.length).split(' '); w[3] = 'شك';
  const res = R.assess(P.T, P.passage, 0, w.join(' '));
  assert.strictEqual(R.decide(res, P.passage, P.T, true).stop, 3);
  assert.deepStrictEqual(R.decide(res, P.passage, P.T, true, { vetoed: new Set([3]) }), { commit: P.passage.length });
});
test('Quran model second opinion: said / not said / can\'t tell', () => {
  const P = passageOf(2, 2, 3);
  const right = 'ذَلِكَ الْكِتَابُ لَا رَيْبَ فِيهِ هُدًى لِلْمُتَّقِينَ الَّذِينَ يُؤْمِنُونَ';
  assert.strictEqual(R.confirm(P.T, 3, right).said, 'said');
  assert.strictEqual(R.confirm(P.T, 3, right.replace('رَيْبَ', 'شَكَّ')).said, 'not');
  assert.strictEqual(R.confirm(P.T, 3, right.replace('رَيْبَ ', '')).said, 'not', 'skipped');
  assert.strictEqual(R.confirm(P.T, 3, 'الَّذِينَ يُؤْمِنُونَ').said, 'unknown', 'the model\'s audio does not reach that word');
  assert.strictEqual(R.confirm(P.T, 3, '').said, 'unknown');
});

test('Quran model: a word skipped after going back to repeat is still a skip (only the latest pass counts)', () => {
  const P = passageOf(1, 1, 7), wi = P.passage.findIndex(([ai, k]) => P.S[ai].an === 5 && k === 2);   // وإياك
  const t = 'إياك نعبد وإياك نستعين اهدنا الصراط المستقيم إياك نعبد نستعين اهدنا الصراط';
  assert.strictEqual(R.confirm(P.T, wi, t).said, 'not');
  assert.strictEqual(R.confirm(P.T, wi, 'إياك نعبد وإياك نستعين اهدنا الصراط').said, 'said');
});

test('sound-alike letters: والسابعين is والصابئين (how the model heard Hamza), but different words stay different', () => {
  const S = (a, b) => R.same(R.norm(a), R.norm(b));
  assert.strictEqual(S('والسابعين', 'والصابئين'), true);
  assert.strictEqual(S('المغدوب', 'المغضوب'), true);
  assert.strictEqual(S('الطالين', 'الضالين'), true);
  assert.strictEqual(S('الظالمين', 'الضالين'), false);
  assert.strictEqual(S('يعلمون', 'يعملون'), false);
  assert.strictEqual(S('تعلمون', 'تعملون'), false);
  assert.strictEqual(S('الكافرين', 'الكاذبين'), false);
  assert.strictEqual(S('قل', 'كل'), false);
});
test('makharij: a word matched only by sound-alike letters is its own kind of slip (when asked for)', () => {
  const P = passageOf(2, 62, 62), at = P.passage.findIndex(([ai, k]) => [].concat(P.S[ai].i[k]).join('').includes('الصابئين'));
  const H = P.passage.map(([ai, k], i) => i === at ? 'والسابعين' : [].concat(P.S[ai].i[k]).join(' ')).join(' ');
  assert.strictEqual(R.track(P.T, 0, H, false, { makharij: true }).status[at], 'mk');
  assert.strictEqual(R.track(P.T, 0, H, false).status[at], 'ok');
  assert.strictEqual(R.sameSound(R.norm('والسابعين'), R.norm('والصابئين')), true);
  assert.strictEqual(R.sameSpelling(R.norm('والسابعين'), R.norm('والصابئين')), false);
});

test('a runaway repetition from the model is cut, real repeats stay', () => {
  assert.strictEqual(R.unloop('ما كانت ما كانت ما كانت ما كانت'), 'ما كانت');
  assert.strictEqual(R.unloop('فقد ضره سبيله سبيلهم سبيلهم سبيلهم سبيلهم'), 'فقد ضره سبيله سبيلهم');
  assert.strictEqual(R.unloop('هيهات هيهات لما توعدون'), 'هيهات هيهات لما توعدون');
  // what Whisper writes over silence (its YouTube subtitles) is dropped
  assert.strictEqual(R.unloop('ترجمة نانسي قنقر'), '');
  assert.strictEqual(R.unloop('ولا الضالين اشتركوا في القناة'), 'ولا الضالين');
  assert.strictEqual(R.unloop('كلا سوف تعلمون ثم كلا سوف تعلمون'), 'كلا سوف تعلمون ثم كلا سوف تعلمون');
});

test('a wrong word heard differently each time is a mishearing; the same each time is a slip', () => {
  assert.ok(R.consistent(['نَسْتَأُونَ', 'نَسْتَءُونَ']));
  assert.ok(!R.consistent(['يَحْبِي', 'يَحْت']));
  assert.ok(!R.consistent(['يحبي', 'يحزي']));            // short words must agree exactly
  assert.ok(!R.consistent(['وَعُمِيكَ']));
  const P = passageOf(112, 1, 4);
  const qt = R.tracker(P.T, P.passage.length, {});
  let pos = qt.feed(0, R.prep('قل هو الله احد الله الصمد'), false).pos;
  const r = qt.feed(pos, R.prep('الله الصمد لم يكتب ولم يولد ولم يكن له كفوا'), false);
  assert.ok(r.stop, 'stops on the wrong word');
  assert.deepStrictEqual(qt.readings(r.stop.wi), ['يكتب']);
  assert.ok(qt.doubt(r.stop.wi)); assert.ok(!qt.doubt(r.stop.wi), 'only once');
  assert.strictEqual(qt.votes(r.stop.wi).bad, 1, 'one more window has to hear it wrong');
  qt.forget(0); assert.deepStrictEqual(qt.readings(r.stop.wi), []);
});

// ---------- the Quran sounds model (phonemes) ----------
const phon = n => JSON.parse(fs.readFileSync(path.join(__dirname, '../site/phon', n + '.json'), 'utf8'));
function soundsOf(P) {
  const PH = {}; for (const a of P.S) PH[a.sn] = PH[a.sn] || phon(a.sn);
  return R.phUnits(P.S, P.passage, (sn, an) => PH[sn][an - 1]);
}
// what the sounds model would write for units a..b-1 (inside the ayah, no stops)
const said = (U, a, b) => U.slice(a, b).map(u => u.forms[0]).join('');

test('sounds model: a right recitation moves on; a skipped word, a wrong vowel and a makharij slip stop', () => {
  const P = passageOf(1, 1, 7), U = soundsOf(P);
  assert.ok(U.length >= 25 && U.every(u => u.forms.length));
  const run = (heard) => {
    const qt = R.tracker(P.T, P.passage.length, { ph: U, makharij: true }); let pos = 0, stop = null;
    // the model hears the last 8 s, every second: here, growing windows of up to ~9 units
    for (let e = 1; e <= U.length && !stop; e++) {
      const r = qt.feed(pos, heard(Math.max(0, e - 9), e), e > 9); pos = r.pos; stop = r.stop;
    }
    if (!stop) for (let k = 0; k < 3 && !stop; k++) { const r = qt.feed(pos, heard(U.length - 9, U.length), true); pos = r.pos; stop = r.stop; }
    return { pos, stop };
  };
  const right = run((a, b) => said(U, a, b));
  assert.strictEqual(right.stop, null); assert.strictEqual(right.pos, P.passage.length);
  // skip: unit 9 (مَالِكِ) not said
  const ms = run((a, b) => U.slice(a, b).filter((_, k) => a + k !== 9).map(u => u.forms[0]).join(''));
  assert.ok(ms.stop && ms.stop.wi === U[9].wi && ms.stop.kind === 'ms', JSON.stringify(ms.stop));
  // a wrong vowel: نَستَعِۦۦن said as نَستَعُۥۥن (i'rab / harakat)
  const ni = U.findIndex(u => u.forms[0].includes('نَستَعِ'));   // (forms are normalised: one ۦ)
  const wr = run((a, b) => U.slice(a, b).map((u, k) => a + k === ni ? u.forms[0].replace('عِۦ', 'عُۥ') : u.forms[0]).join(''));
  assert.ok(wr.stop && wr.stop.wi === U[ni].wi && wr.stop.kind === 'wr', JSON.stringify(wr.stop));
  // makharij: صِرَاطَ said with س
  const si = U.findIndex(u => u.forms[0].startsWith('صِرَا'));
  const mk = run((a, b) => U.slice(a, b).map((u, k) => a + k === si ? u.forms[0].replace('صِ', 'سِ') : u.forms[0]).join(''));
  assert.ok(mk.stop && mk.stop.wi === U[si].wi && mk.stop.kind === 'mk', JSON.stringify(mk.stop));
});

test('sounds model: a basmala / isti\'adha said before the passage is ignored, but not one that is in the passage', () => {
  // قَدۡ سَمِعَ (58:1) after the basmala: the basmala's سمِ…للَاه must not read as سَمِعَ ٱللَّهُ said wrong
  const P = passageOf(58, 1, 2), U = soundsOf(P);
  const out = R.phWithoutPreamble('بِسمِللَااهِررَحمَاانِررَحِۦۦۦۦمقَدڇسَمِعَلَا', U, 0);
  assert.ok(out.startsWith('قَد'), out);
  assert.ok(R.phWithoutPreamble('مِللَااهِررَحمَاانِررَحِۦۦمقَدڇسَمِعَ', U, 0).startsWith('قَد'));   // cut at the window's start
  // al-Fatiha 1:1 is the basmala; 16:98 holds most of the isti'adha: kept
  const F = soundsOf(passageOf(1, 1, 2));
  assert.ok(R.phWithoutPreamble('بِسمِللَااهِررَحمَاانِررَحِۦۦۦۦم', F, 2).includes('بِسمِ'));
  const N = soundsOf(passageOf(16, 98, 98)), mid = Math.floor(N[N.length - 1].wi / 2);
  const istiadha = N.slice(-6).map(u => u.forms[0]).join('');
  assert.strictEqual(R.phWithoutPreamble(istiadha, N, mid), R.phNorm(istiadha));
});

// per-frame scores (`lp`) as the server sends them, for sounds s: each letter 2 frames sure, a blank between; weak:
// {at: index in s, as: letter} — that letter only softly (blank wins the frame), `as` a little more likely than others
function synthLp(s, weak) {
  const V = ' ءبتثجحخدذرزسشصضطظعغفقكلمنهويۦۥاَُِ۪ـٲڇں۾ؙۜ'.split(''); V[29] = 'ا'; V[30] = 'ۦ'; V[31] = 'ۥ';
  const frames = [], frame = (pr) => { const f = new Array(43).fill(1e-6); for (const [c, p] of pr) f[V.indexOf(c)] = p; frames.push(f); };
  [...s].forEach((c, i) => {
    if (weak && weak.at === i) { frame([[' ', 0.6], [weak.as, 0.35], [c, 0.02]]); frame([[' ', 0.9]]); return; }
    frame([[c, 0.95]]); frame([[c, 0.9]]); frame([[' ', 0.95]]);
  });
  const bytes = Buffer.from(frames.flatMap(f => f.map(p => Math.max(0, Math.min(255, Math.round(-16 * Math.log(p)))))));
  return bytes.toString('base64');
}

test('sounds model GOP: a last vowel said softly is scored on its frames — the wrong vowel stops, the right one and a stop don\'t', () => {
  const P = passageOf(1, 1, 7), U = soundsOf(P);
  const mi = U.findIndex(u => u.forms[0].startsWith('مَال'));
  const full = U[mi].forms[0], bare = full.slice(0, -1);              // مَالِكِ → مَالِك (as at a stop)
  assert.ok(U[mi].forms.includes(bare) && 'ِ'.includes(full.slice(-1)), full);
  const before = said(U, mi - 3, mi), after = said(U, mi + 1, mi + 4);
  const st = (lp) => (R.trackPh(U, U[mi - 3].wi, R.phLp(lp).ph, false, { lp: R.phLp(lp) }) || {}).status[U[mi].wi];
  // the model's best guess drops the vowel in each case; only its scores tell them apart
  const s = before + full + after, at = before.length + full.length - 1;
  assert.strictEqual(R.phLp(synthLp(s, { at, as: 'ُ' })).ph, R.phLp(synthLp(s, { at, as: ' ' })).ph);
  assert.strictEqual(st(synthLp(s, { at, as: 'ُ' })), 'wr');           // مَالِكُ: a wrong i'rab, said softly
  assert.strictEqual(st(synthLp(s, { at, as: 'ِ' })), 'ok');           // مَالِكِ said softly
  assert.strictEqual(st(synthLp(s, { at, as: ' ' })), 'ok');           // stopped on it: no vowel at all
  // without lp (the old server) the same sounds are right
  assert.strictEqual(R.trackPh(U, U[mi - 3].wi, R.phLp(synthLp(s, { at, as: 'ُ' })).ph, false, {}).status[U[mi].wi], 'ok');
});

test('sounds model: restarting inside a joined unit after a correction, ة said as ت, a hidden nun said plainly — no mistakes (2:280)', () => {
  const P = passageOf(2, 280, 280), U = soundsOf(P);
  const unitOf = s => U.find(u => u.forms[0].startsWith(s));
  const m = unitOf('مَيسَرَ'), b = unitOf('عُسرَ');
  const st = (pos, h) => (R.trackPh(U, pos, h, false, { makharij: true }) || {}).status || {};
  // stopped on وَأَن (inside مَيۡسَرَةٖۚ وَأَن تَصَدَّقُواْ), restarted from it — with ikhfa (ںںں) or a plain ن
  assert.strictEqual(st(m.wi + 1, 'وَءَںںںتَصَددَقُۥۥخَيرُللَكُم')[m.wi + 1], 'ok');
  assert.strictEqual(st(m.wi + 1, 'وَءَنتَصَددَقُۥۥخَيرُللَكُم')[m.wi + 1], 'ok');
  // …but a makharij slip there still counts, and skipping وَأَن is still caught
  const slip = st(m.wi + 1, 'وَءَنتَسَددَقُۥۥخَيرُللَكُم');
  assert.deepStrictEqual([slip[m.wi + 1], slip[m.wi + 2]], ['ok', 'mk']);   // on the word it is in
  assert.notStrictEqual(st(m.wi + 1, 'تَصَددَقُۥۥخَيرُللَكُم')[m.wi + 1], 'ok');
  // عُسۡرَةٖ فَنَظِرَةٌ: ة said as ت at a stop, a plain ن for the tanween's ikhfa
  assert.strictEqual(st(b.wi, 'عُسرَتفَنَظِرَتءِلَاا')[b.wi], 'ok');
  assert.strictEqual(st(b.wi, 'عُسرَتِنفَنَظِرَتُنءِلَاا')[b.wi], 'ok');
  // restarted at فَنَظِرَةٌ, stopping on it with ت
  assert.strictEqual(st(b.wi + 1, 'فَنَظِرَتءِلَاامَيسَرَه')[b.wi + 1], 'ok');
});

test('sounds model: in a joined unit only the words heard count, and the mistake is put on its own word (67:17, 67:30)', () => {
  const P = passageOf(67, 17, 17), U = soundsOf(P), at = P.passage.length;
  const wi = U.find(u => u.forms[0].startsWith('حَاصِبَ')).wi;           // حَاصِبٗاۖ فَسَتَعۡلَمُونَ
  let t = 0, stop = null, pos = wi; const q = R.tracker(P.T, at, { ph: U, makharij: true });
  const feed = h => { const r = q.feed(pos, h, true, t += 0.3); pos = r.pos; if (r.stop) stop = r.stop; };
  for (const h of ['عَلَيكُمحَااصِبَا', 'عَلَيكُمحَااصِبَاا', 'عَلَيكُمحَااصِبَااكَيف', 'لَيكُمحَااصِبَااكَيفَنَذِۦۦ',
    ...Array(8).fill('حَااصِبَااكَيفَنَذِۦۦۦر')]) if (!stop) feed(h);
  assert.deepStrictEqual([stop && stop.wi, stop && stop.kind], [wi + 1, 'ms']);
  // the last unit of the surah: its first word heard is not the whole unit heard; a wrong word inside it is the one marked
  const E = passageOf(67, 30, 30), V = soundsOf(E), g = V[V.length - 1];
  const r = R.trackPh(V, g.wi, 'غَورَںںںفَمَ', true, { makharij: true });
  assert.strictEqual(r.ended, false); assert.strictEqual(r.status[g.wi + 4], undefined);
  const w = R.trackPh(V, g.wi, 'غَورَںںںفَمَييَجڇهِكُ۾۾۾بِمَاااءِممممَعِۦۦن', true, { makharij: true }).status;
  assert.deepStrictEqual([0, 1, 2, 3, 4].map(k => w[g.wi + k]), ['ok', 'ok', 'wr', 'ok', 'ok']);
});

test('sounds model: a phrase that comes again further on is taken as the near one (9:2 / 9:3)', () => {
  const P = passageOf(9, 2, 3), U = soundsOf(P), wi = U.find(u => u.forms[0].startsWith('مُعجِزِ')).wi;
  let pos = wi; const q = R.tracker(P.T, P.passage.length, { ph: U, makharij: true });
  for (let k = 1; k < 8; k++) { const r = q.feed(pos, 'وَعلَمُۥۥءَننننَكُمغَيرُمُعجِزِللَااهِ', true, k * 0.3); pos = r.pos; assert.strictEqual(r.stop, null); }
  assert.ok(pos <= wi + 3);
});

// ---------- ahkam (tajweed) against Husain bs's lengths ----------
const { timed, windowsOf } = require('./sounds');
/** a passage said with these lengths, played to the tracker as live windows → the ahkam it settles, and its stops */
function hearHukm(sn, a, b, over) {
  const U = soundsOf(passageOf(sn, a, b)), n = U[U.length - 1].wi + U[U.length - 1].n, tr = R.tracker([], n, { ph: U, makharij: true, hukm: true });
  let pos = 0; const got = [], stops = [];
  for (const w of windowsOf(timed(sn, a, b, over))) {
    const r = tr.feed(pos, w.ph, w.full, w.t, w.lp);
    got.push(...(r.hukm || [])); if (r.stop) { stops.push(r.stop); tr.forget(r.stop.wi); pos = r.stop.wi + 1; } else pos = r.pos;
  }
  return { got, bad: got.filter(h => !h.ok), stops, U };
}
const unitAt = (U, start) => U.findIndex(u => u.forms[0].startsWith(start));

test('ahkam: each rule of the book is found on its word', () => {
  const kinds = (sn, a, b) => soundsOf(passageOf(sn, a, b)).flatMap(u => (u.hukm || []).map(h => [u.wi + h.x, h.kind]));
  assert.ok(kinds(1, 7, 7).some(([, k]) => k === 'laz'), 'ٱلضَّآلِّينَ');
  assert.ok(kinds(110, 1, 1).some(([w, k]) => k === 'mut' && w === 1), 'جَآءَ');
  assert.ok(kinds(108, 1, 1).some(([w, k]) => k === 'ghu' && w === 0) && kinds(108, 1, 1).some(([w, k]) => k === 'mun' && w === 0), 'إِنَّآ أَعۡطَيۡنَٰكَ');
  assert.ok(kinds(99, 7, 7).some(([w, k]) => k === 'idg' && w === 0), 'فَمَن يَعۡمَلۡ');
  assert.ok(kinds(104, 1, 1).some(([, k]) => k === 'idl'), 'هُمَزَةٖ لُّمَزَةٍ');
  assert.ok(kinds(98, 4, 4).some(([, k]) => k === 'iql'), 'مِنۢ بَعۡدِ');
  assert.ok(kinds(105, 4, 4).some(([, k]) => k === 'sha'), 'تَرۡمِيهِم بِحِجَارَةٖ');
  // ۞ before the word, and هَٰٓأَنتُمۡ / يَٰٓأَيُّهَا: munfasil although written as one word
  assert.deepStrictEqual(kinds(35, 15, 15).filter(([w]) => w === 0).map(x => x[1]).filter(k => k[0] === 'm'), ['mun']);
  // a place where Husain bs's own munfasil is long (لَنَآ أَوۡ 7:53) is left free
  const w753 = passageOf(7, 53, 53), i = w753.S ? w753.S[0].d.findIndex(d => d.startsWith('لَنَآ')) : 22;
  assert.ok(!kinds(7, 53, 53).some(([w, k]) => k === 'mun' && w === i));
});

test('ahkam: recited with Husain bs\'s lengths → all fine, and no word stops', () => {
  for (const [sn, a, b] of [[1, 1, 7], [110, 1, 3], [108, 1, 3], [99, 1, 8]]) {
    const r = hearHukm(sn, a, b);
    assert.deepStrictEqual(r.bad, [], `${sn}`); assert.deepStrictEqual(r.stops, [], `${sn}`); assert.ok(r.got.length >= (sn === 1 ? 1 : 3), `${sn}: ${r.got.length} judged`);
  }
});

test('ahkam: a madd or ghunna cut short is marked on its word, with both lengths — and is never a word mistake', () => {
  let U = soundsOf(passageOf(110, 1, 3)), x = unitAt(U, 'جَا');
  let r = hearHukm(110, 1, 3, { [x]: 8 });
  assert.deepStrictEqual(r.bad.map(h => [h.wi, h.kind]), [[U[x].wi, 'mut']]); assert.deepStrictEqual(r.stops, []);
  assert.ok(r.bad[0].sec < 0.5 && r.bad[0].his > 1.2, JSON.stringify(r.bad[0]));
  U = soundsOf(passageOf(108, 1, 3)); x = U.findIndex(u => u.hukm.some(h => h.kind === 'ghu'));
  r = hearHukm(108, 1, 3, { [x]: raw => raw.replace('نننن', 'نن') });
  assert.ok(r.bad.some(h => h.kind === 'ghu' && h.wi === U[x].wi), JSON.stringify(r.bad)); assert.deepStrictEqual(r.stops, []);
});

test('ahkam: madd munfasil — short like Husain bs is right, stretched is marked', () => {
  const U = soundsOf(passageOf(108, 1, 3)), x = U.findIndex(u => u.hukm.some(h => h.kind === 'mun'));
  const P = JSON.parse(fs.readFileSync(path.join(__dirname, '../site/phon/108.json'))), raw = P[0][x][1], cut = raw.search(/[اۥۦ]{4,}/);
  const play = f => { const o = []; [...raw].forEach((c, i) => o.push([c, i >= cut && i < cut + 4 ? f : raw.slice(i, i + 4) === c.repeat(4) || (c === 'ن') ? 5 : 3])); return o; };
  assert.ok(hearHukm(108, 1, 3, { [x]: play(2) }).bad.every(h => h.kind !== 'mun'));
  assert.ok(hearHukm(108, 1, 3, { [x]: play(11) }).bad.some(h => h.kind === 'mun'));
});

test('sounds: a slip on the passage\'s last word is caught (Hamza\'s log: يُظۡلَمُونَ said with ز was let through)', () => {
  const words = JSON.parse(fs.readFileSync(path.join(__dirname, '../site/words/2.json'))), P = JSON.parse(fs.readFileSync(path.join(__dirname, '../site/phon/2.json')));
  const sents = [{ ...words[280], sn: 2, an: 281 }], pas = sents[0].d.map((_, k) => [0, k]);
  const run = end => {
    const tr = R.tracker(R.tokens(sents, pas), pas.length, { makharij: true, ph: R.phUnits(sents, pas, (s, a) => P[a - 1]) });
    let pos = pas.length - 4, t = 0; const out = [];
    for (const h of ['كَسَبَت', 'كَسَبَتوَهُم', 'كَسَبَتوَهُملَاا', 'كَسَبَتوَهُملَاا' + end.slice(0, 4), ...Array(8).fill('كَسَبَتوَهُملَاا' + end)]) { const r = tr.feed(pos, h, false, t, null); t += 0.33; pos = r.pos; if (r.stop) return [r.stop.wi, r.stop.kind, pas.length]; }
    return [pos, 'none', pas.length];
  };
  let [wi, kind, n] = run('يُزلَمُۥۥن'); assert.deepStrictEqual([wi, kind], [n - 1, 'mk']);
  [wi, kind, n] = run('يُظلَمُۥۥن'); assert.deepStrictEqual([wi, kind], [n, 'none']);
  [wi, kind, n] = run('يَعلَمُۥۥن'); assert.deepStrictEqual([wi, kind], [n - 1, 'wr']);
});

