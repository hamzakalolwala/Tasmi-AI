// App tests in headless Chrome with a fake speech recogniser that behaves like Chrome's (interim words, then a final
// phrase, then the recogniser ends and is restarted). node --test test/app.test.js
const test = require('node:test');
const assert = require('node:assert');
const { chromium } = (() => { for (const m of [process.env.PLAYWRIGHT, 'playwright', '/opt/npm-tools/node_modules/playwright', '/opt/node-tools/node_modules/playwright']) { if (!m) continue; try { return require(m); } catch (e) {} } throw new Error('Playwright not found: set PLAYWRIGHT'); })();
const { start } = require('./server');

let srv, browser, base;
test.before(async () => {
  srv = await start(0); base = `http://127.0.0.1:${srv.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROME || (require('fs').existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined), args: ['--no-sandbox'] });
});
test.after(async () => { await browser?.close(); srv?.close(); });

const FAKE_SR = () => {
  class FakeSR {
    constructor() { this.lang = ''; }
    start() { window.__sr = this; window.__srStarts = (window.__srStarts || 0) + 1; }
    stop() { this.abort(); }
    abort() { if (window.__sr === this) window.__sr = null; setTimeout(() => this.onend && this.onend(), 0); }
    emit(text, final) {
      this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: final })] });
      if (final) { if (window.__sr === this) window.__sr = null; setTimeout(() => this.onend && this.onend(), 0); }
    }
    /** the session ends with no final result (Android does this), optionally after an error */
    end(error) {
      if (window.__sr === this) window.__sr = null;
      if (error) this.onerror && this.onerror({ error });
      setTimeout(() => this.onend && this.onend(), 0);
    }
  }
  window.SpeechRecognition = window.webkitSpeechRecognition = FakeSR;
  window.__spoken = [];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const ready = async () => { for (let i = 0; i < 200 && !window.__sr; i++) await wait(10); return window.__sr; };
  /** the reciter says a phrase: words arrive one by one (interim), then the whole phrase as final */
  window.recite = async (text, { final = true } = {}) => {
    const sr = await ready(); if (!sr) throw new Error('not listening');
    const w = text.trim().split(/\s+/);
    for (let i = 1; i <= w.length; i++) { if (window.__sr !== sr) return 'stopped'; sr.emit(w.slice(0, i).join(' '), false); await wait(5); }
    if (window.__sr !== sr) return 'stopped';
    if (final) sr.emit(text, true);
    await wait(120);
    return 'done';
  };
};

async function open(set) {
  const page = await browser.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e))); page.errs = errs;
  await page.addInitScript(() => { try { if (!sessionStorage.__cleared) { localStorage.clear(); sessionStorage.__cleared = 1; } } catch (e) {} });
  await page.addInitScript(FAKE_SR);
  await page.route('**/verses.quran.foundation/**', r => r.abort());   // (the mushaf's letters come from the net: its own test below)
  await page.goto(base + '/site/index.html?test=1');
  await page.waitForFunction(() => window.__app && window.__app.passage.length > 0);
  if (set) await choose(page, set);
  await page.evaluate(() => {
    window.sp = (a, b) => __app.passage.slice(a, b).flatMap(([ai, k]) => [].concat(__app.S[ai].i[k])).join(' ');
    window.here = i => { const a = __app.S[__app.passage[i ?? __app.pos][0]]; return a.sn + ':' + a.an; };
    window.wi = (sn, an, k = 0) => __app.passage.findIndex(([ai, w]) => __app.S[ai].sn === sn && __app.S[ai].an === an && w === k);
  });
  return page;
}
async function choose(page, set) {
  await page.evaluate(async set => {
    for (const [k, v] of Object.entries(set)) document.getElementById(k).value = v;
    document.getElementById('unit').dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 400));
  }, set);
  return page.evaluate(() => ({ desc: document.getElementById('unitDesc').textContent, first: [__app.S[0].sn, __app.S[0].an],
    last: [__app.S.at(-1).sn, __app.S.at(-1).an], headers: [...document.querySelectorAll('#mushaf .sh:not(.bs)')].map(h => h.textContent) }));
}
const startTasmi = page => page.click('#mainBtn');
const state = page => page.evaluate(() => ({ pos: __app.pos, st: __app.W.map(w => w.st), spoken: [...__spoken], stop: __app.stop && __app.stop.i,
  listening: __app.listening, card: document.getElementById('stopCard').className }));
const strip = s => s.replace(/[ً-ْۡ]/g, '');

test('perfect recitation of al-Ikhlas: all green, never stopped', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  await p.evaluate(async () => { for (const an of [1, 2, 3, 4]) await recite(sp(wi(112, an), an < 4 ? wi(112, an + 1) : __app.passage.length)); });
  const s = await state(p);
  assert.deepStrictEqual(p.errs, []);
  assert.strictEqual(s.pos, s.st.length);
  assert.ok(s.st.every(x => x === 'ok'), JSON.stringify(s.st));
  assert.deepStrictEqual(s.spoken, []);
  await p.close();
});

test('THE BUG: a wrong word mid-ayah stops right there, while still reciting — no jump back to the ayah start', async () => {
  const p = await open({ unit: 'page', page: 2 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    await recite(sp(0, 1));                                                // الم
    const s = wi(2, 2), e = wi(2, 3), w = sp(s, e).split(' '); w[3] = 'شك';  // لا شك فيه instead of لا ريب فيه
    await recite(w.join(' ') + ' ' + sp(e, e + 3), { final: false });
    await new Promise(r => setTimeout(r, 1000));            // the wrong word held (Chrome did not rewrite it)
    return { s, stoppedBeforeFinal: __app.stop != null && __spoken.length === 1 };
  });
  const s1 = await state(p);
  assert.strictEqual(r.stoppedBeforeFinal, true, 'stopped before the phrase ended');
  assert.strictEqual(s1.stop, r.s + 3);
  assert.strictEqual(s1.pos, r.s + 3, 'continues from the wrong word');
  assert.strictEqual(s1.st[r.s + 3], 'wr');
  assert.ok(s1.st.slice(r.s, r.s + 3).every(x => x === 'ok'));
  assert.strictEqual(s1.spoken.length, 1);
  assert.strictEqual(strip(s1.spoken[0]), 'ريب');
  // listening resumes by itself; the reciter carries on from the corrected word
  await p.evaluate(async r => { await recite(sp(r.s + 3, wi(2, 3))); }, r);
  const s2 = await state(p);
  assert.strictEqual(s2.listening, true, 'listening again on its own');
  assert.strictEqual(s2.st[r.s + 3], 'fixed');
  assert.strictEqual(s2.spoken.length, 1, 'no second stop');
  assert.strictEqual(s2.card, '');
  await p.close();
});

test('after a correction, starting the ayah again from the beginning is fine', async () => {
  const p = await open({ unit: 'page', page: 2 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    await recite(sp(0, wi(2, 4)));
    const s = wi(2, 4), e = wi(2, 5), w = sp(s, e).split(' '); w.splice(5, 1);    // skipped the 6th word of ayah 4
    await recite(w.join(' '));
    const afterStop = __app.pos;
    await recite(sp(s, e));                                                         // starts ayah 4 again, correctly
    return { s, e, afterStop };
  });
  const st = await state(p);
  assert.strictEqual(r.afterStop, r.s + 5);
  assert.strictEqual(st.pos, r.e);
  assert.strictEqual(st.st[r.s + 5], 'fixed');
  assert.strictEqual(st.spoken.length, 1);
  await p.close();
});

test('a late result from before the stop is ignored', async () => {
  const p = await open({ unit: 'range', surah: 67, from: 1, to: 2 });
  await startTasmi(p);
  const before = await p.evaluate(async () => {
    const w = sp(0, 8).split(' '); w[2] = 'الذين';
    const old = window.__sr;
    await recite(w.join(' '), { final: false });
    await new Promise(r => setTimeout(r, 1000));
    const pos = __app.pos;
    old.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: sp(0, 12) }], { isFinal: true })] });   // stale
    await new Promise(r => setTimeout(r, 100));
    return { pos, after: __app.pos };
  });
  assert.strictEqual(before.after, before.pos);
  await p.close();
});

test("isti'adha and basmala are ignored; a page crossing three surahs is recited without stops", async () => {
  const p = await open({ unit: 'page', page: 604 });
  await startTasmi(p);
  await p.evaluate(async () => {
    await recite('أعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم');
    const b113 = wi(113, 1), b114 = wi(114, 1), n = __app.passage.length;
    await recite(sp(0, b113)); await recite('بسم الله الرحمن الرحيم');
    await recite(sp(b113, b114)); await recite('بسم الله الرحمن الرحيم');
    await recite(sp(b114, n)); await recite('صدق الله العظيم');
  });
  const s = await state(p);
  assert.strictEqual(s.spoken.length, 0);
  assert.strictEqual(s.pos, s.st.length);
  assert.ok(s.st.every(x => x === 'ok'));
  await p.close();
});

test('words light up while being recited (before the phrase is final)', async () => {
  const p = await open({ unit: 'range', surah: 1, from: 1, to: 7 });
  await startTasmi(p);
  await p.evaluate(async () => { const sr = await (async () => { for (let i = 0; i < 100 && !window.__sr; i++) await new Promise(r => setTimeout(r, 10)); return window.__sr; })(); sr.emit(sp(0, 6), false); });
  await p.waitForTimeout(50);
  // words being heard light up; the first ones are already confirmed (green) while the phrase goes on
  const r = await p.evaluate(() => ({ live: document.querySelectorAll('#mushaf .w.live').length, ok: document.querySelectorAll('#mushaf .w.ok').length }));
  assert.ok(r.live >= 3, JSON.stringify(r));
  assert.strictEqual(r.live + r.ok, 6);
  await p.close();
});

test('"I said it right" clears the mistake', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  await p.evaluate(async () => { const w = sp(0, 4).split(' '); w[3] = 'واحد'; await recite(w.join(' ')); document.getElementById('scRight').click(); });
  const s = await state(p);
  assert.strictEqual(s.st[3], 'ok');
  assert.strictEqual(s.pos, 4);
  await p.close();
});

test('finish shows a summary with what to revise', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  const txt = await p.evaluate(async () => {
    await recite(sp(0, 4));
    const w = sp(4, 6).split(' '); w[1] = 'الكريم'; await recite(w.join(' '));
    await recite(sp(5, 6));
    document.getElementById('doneBtn').click();
    return document.getElementById('sumDlg').textContent;
  });
  assert.match(txt, /Mistakes/); assert.match(txt, /Revise/); assert.match(txt, /112:2/);
  await p.close();
});

// ---------- choosing safha / ruba / nisf / para / ayah (Madani 604-page mushaf) ----------
test('safha 2 = 2:1–2:5; safha 604 = surahs 112–114 with surah headers', async () => {
  const p = await open();
  let r = await choose(p, { unit: 'page', page: 2 });
  assert.deepStrictEqual([r.first, r.last], [[2, 1], [2, 5]]);
  r = await choose(p, { unit: 'page', page: 604 });
  assert.deepStrictEqual([r.first, r.last], [[112, 1], [114, 6]]);
  assert.strictEqual(r.headers.length, 3);
  await p.close();
});
test('ruba 2 of para 1 = 2:44–2:74; para 2 starts at 2:142; nisf 2 of para 30 ends at 114:6', async () => {
  const p = await open();
  assert.deepStrictEqual(Object.values(await choose(p, { unit: 'ruba', para: 1, ruba: 2 })).slice(1, 3), [[2, 44], [2, 74]]);
  assert.deepStrictEqual((await choose(p, { unit: 'juz', para: 2 })).first, [2, 142]);
  assert.deepStrictEqual((await choose(p, { unit: 'nisf', para: 30, nisf: 2 })).last, [114, 6]);
  await p.close();
});
test("mushaf lines: safha 562 is laid out in the printed page's lines; switching them off keeps what was marked", async () => {
  const p = await open({ unit: 'page', page: 562 });
  await p.waitForSelector('#mushaf .ln');
  const look = () => p.evaluate(() => {
    const box = document.getElementById('mushaf').getBoundingClientRect();
    return { lines: [...document.querySelectorAll('#mushaf .ln')].map(l => +l.dataset.line % 16),
      over: [...document.querySelectorAll('#mushaf .ln')].filter(l => l.scrollWidth > l.clientWidth + 1).length,
      words: document.querySelectorAll('#mushaf .w').length, all: __app.S.reduce((n, a) => n + a.d.length, 0), page: document.documentElement.scrollWidth <= innerWidth };
  });
  let r = await look();
  assert.deepStrictEqual(r.lines, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);   // (1–2: the surah's name and basmala)
  assert.strictEqual(r.words, r.all); assert.strictEqual(r.over, 0); assert.ok(r.page);
  await p.evaluate(() => linesOn.click());
  r = await look();
  assert.strictEqual(r.lines.length, 0); assert.strictEqual(r.words, r.all);
  await p.close();
});

test('ayah to ayah: the whole printed pages stay; only the chosen ayat are masked; the page turns by itself, and it ends at the ayah chosen', async () => {
  const p = await open({ unit: 'range', surah: 2, from: 20, to: 28 });
  const look = () => p.evaluate(() => { const sh = document.querySelector('.sheet.on'), L = [...sh.querySelectorAll('.ln')];
    return { sheets: document.querySelectorAll('.sheet').length, page: sh.dataset.page, lines: L.length, over: L.filter(l => l.scrollWidth > l.clientWidth + 1).length,
      plain: sh.querySelectorAll('.cx').length, masked: [...sh.querySelectorAll('.w.p')].every(w => getComputedStyle(w.firstChild).opacity === '0'), seen: [...sh.querySelectorAll('.cx')].every(w => getComputedStyle(w.firstChild).opacity === '1'),
      n: __app.S.length, words: __app.passage.length, w: document.querySelectorAll('.w').length }; });
  const all = await p.evaluate(async () => { const a = await (await fetch('words/2.json')).json(), n = (f, t) => a.slice(f - 1, t).reduce((x, y) => x + y.d.length, 0); return [n(17, 19), n(29, 29), n(20, 28)]; });
  let r = await look();
  assert.deepStrictEqual([r.sheets, r.page, r.lines, r.over, r.plain, r.masked, r.seen, r.n, r.words, r.w], [2, '4', 15, 0, all[0], true, true, 9, all[2], all[2]], JSON.stringify(r));
  await withMac(p); const a = await live(p, windowsOf(timed(2, 20, 25)), 15, true); assert.deepStrictEqual(a.wrong, []);
  r = await look(); assert.deepStrictEqual([r.page, r.lines, r.plain], ['5', 15, all[1]], JSON.stringify(r));
  // the end: it stops there, also when he recites on
  const b = await live(p, windowsOf(timed(2, 26, 30)), 15, true); assert.deepStrictEqual([b.wrong, b.pos], [[], all[2]]); assert.match(b.desc, /2:20.*2:28/);
  assert.deepStrictEqual(p.errs, []); await p.close();
});

test('one ayah, and Next / Previous through ayat, pages and ruba', async () => {
  const p = await open();
  await choose(p, { unit: 'ayah', surah: 2, ayah: 255 });
  await p.click('#nextU'); await p.waitForTimeout(300);
  assert.deepStrictEqual(await p.evaluate(() => [__app.S[0].sn, __app.S[0].an]), [2, 256]);
  await choose(p, { unit: 'ruba', para: 1, ruba: 4 });
  // (a part of several pages: Next turns its own pages first)
  const pages = await p.evaluate(() => document.querySelectorAll('.sheet').length); assert.ok(pages > 1);
  await p.click('#nextU'); assert.deepStrictEqual(await p.evaluate(() => [ruba.value, [...document.querySelectorAll('.sheet')].findIndex(s => s.classList.contains('on'))]), ['4', 1]);
  for (let i = 1; i < pages; i++) await p.click('#nextU');
  await p.waitForTimeout(300);
  assert.deepStrictEqual(await p.evaluate(() => [para.value, ruba.value]), ['2', '1']);
  await p.click('#prevU'); await p.waitForTimeout(300);
  assert.deepStrictEqual(await p.evaluate(() => [para.value, ruba.value]), ['1', '4']);
  await p.close();
});
test('pages turn as in a mushaf, right to left: Next is on the left, ← goes on, → goes back, and so does dragging the page', async () => {
  const p = await open({ unit: 'page', page: 77 }), at = async n => { await p.waitForFunction(n => page.value === n, n); await p.waitForTimeout(150); };
  const [n, b] = [await p.locator('#nextU').boundingBox(), await p.locator('#prevU').boundingBox()]; assert.ok(n.x < b.x);
  await p.click('#nextU'); await at('78'); await p.click('#prevU'); await at('77');
  await p.keyboard.press('ArrowLeft'); await at('78'); await p.keyboard.press('ArrowRight'); await at('77');
  const drag = (a, z) => p.evaluate(([a, z]) => { const m = document.getElementById('mushaf'), t = x => new Touch({ identifier: 1, target: m, clientX: x, clientY: 300 });
    m.dispatchEvent(new TouchEvent('touchstart', { touches: [t(a)], changedTouches: [t(a)], bubbles: true })); m.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(z)], bubbles: true })); }, [a, z]);
  await drag(60, 260); await at('78'); await drag(260, 60); await at('77');
  await p.close();
});
test('the chosen part is remembered after a reload', async () => {
  const p = await open();
  await choose(p, { unit: 'page', page: 77 });
  await p.reload(); await p.waitForFunction(() => window.__app && window.__app.passage.length > 0); await p.waitForTimeout(300);
  assert.deepStrictEqual(await p.evaluate(() => [unit.value, page.value]), ['page', '77']);
  assert.match(await p.evaluate(() => unitDesc.textContent), /Safha 77/);
  await p.close();
});
test('basmala in the same breath as the start of the next surah: no stop', async () => {
  const p = await open({ unit: 'page', page: 604 });
  await startTasmi(p);
  await p.evaluate(async () => {
    const b113 = wi(113, 1), b114 = wi(114, 1);
    await recite(sp(0, b113));
    await recite('بسم الله الرحمن الرحيم ' + sp(b113, b114));
  });
  const s = await state(p);
  assert.strictEqual(s.spoken.length, 0);
  assert.strictEqual(s.pos, await p.evaluate(() => wi(114, 1)));
  await p.close();
});
test('al-Fatiha: the basmala is ayah 1 there and is checked, not ignored', async () => {
  const p = await open({ unit: 'range', surah: 1, from: 1, to: 7 });
  await startTasmi(p);
  await p.evaluate(async () => { await recite('بسم الله الرحمن الرحيم'); await recite(sp(4, 8)); });
  const s = await state(p);
  assert.ok(s.st.slice(0, 8).every(x => x === 'ok'), JSON.stringify(s.st.slice(0, 8)));
  assert.strictEqual(s.pos, 8);
  await p.close();
});

// ---------- resilience: what real recognisers and phones do ----------
test('a phrase that ends without a final result (Android) is still judged — no false "skipped" stop', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    await recite(sp(0, 4), { final: false }); window.__sr.end();          // ayah 1 heard only as interim, then the session ended
    await new Promise(r => setTimeout(r, 150));
    const after1 = __app.pos;
    await recite(sp(4, 6));
    return { after1, pos: __app.pos };
  });
  const s = await state(p);
  assert.strictEqual(r.after1, 4);
  assert.strictEqual(r.pos, 6);
  assert.deepStrictEqual(s.spoken, []);
  await p.close();
});
test('the same final result delivered twice is judged once', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  const pos = await p.evaluate(async () => {
    const sr = await (async () => { for (let i = 0; i < 100 && !window.__sr; i++) await new Promise(r => setTimeout(r, 10)); return window.__sr; })();
    sr.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: sp(0, 4) }], { isFinal: true })] });
    sr.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: sp(0, 4) }], { isFinal: true })] });
    sr.end(); await new Promise(r => setTimeout(r, 150));
    return __app.pos;
  });
  assert.strictEqual(pos, 4);
  assert.strictEqual(await p.evaluate(() => __log.length), 1);
  await p.close();
});
test('silence (no-speech) keeps listening; repeated network errors back off, then stop with a message', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const next = async () => { for (let i = 0; i < 600 && !window.__sr; i++) await wait(10); return window.__sr; };
    for (let i = 0; i < 3; i++) { (await next()).end('no-speech'); await wait(20); }
    const afterSilence = __app.listening;
    for (let i = 0; i < 3; i++) { (await next()).end('network'); await wait(5); }
    const retryNote = document.getElementById('note').textContent;
    await recite(sp(0, 4));                                                  // the connection came back
    const recovered = { note: document.getElementById('note').textContent, pos: __app.pos };
    const startsBefore = window.__srStarts;
    const t0 = Date.now();
    for (let i = 0; i < 8; i++) { const sr = await next(); if (!sr) break; sr.end('network'); await wait(5); }
    await wait(100);
    return { afterSilence, retryNote, recovered, starts: window.__srStarts - startsBefore, ms: Date.now() - t0, listening: __app.listening,
      note: document.getElementById('note').textContent, btn: document.getElementById('mainTxt').textContent };
  });
  assert.strictEqual(r.afterSilence, true);
  assert.match(r.retryNote, /Trying again/);
  assert.deepStrictEqual(r.recovered, { note: '', pos: 4 });
  assert.ok(r.ms > 2000, 'backed off between retries: ' + r.ms);
  assert.strictEqual(r.listening, false);
  assert.match(r.note, /internet/);
  assert.match(r.btn, /Start|Continue/);
  await p.close();
});
test('microphone blocked → stops at once with a message', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    for (let i = 0; i < 100 && !window.__sr; i++) await new Promise(r => setTimeout(r, 10));
    const n = window.__srStarts; window.__sr.end('not-allowed'); await new Promise(r => setTimeout(r, 300));
    return { more: window.__srStarts - n, listening: __app.listening, note: document.getElementById('note').textContent };
  });
  assert.deepStrictEqual([r.more, r.listening], [0, false]);
  assert.match(r.note, /blocked the microphone/);
  await p.close();
});
test('stopping while the right word is being said does not switch the mic back on', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    const w = sp(0, 4).split(' '); w[3] = 'الكريم';
    const sr = await (async () => { for (let i = 0; i < 100 && !window.__sr; i++) await new Promise(r => setTimeout(r, 10)); return window.__sr; })();
    await new Promise(r => setTimeout(r, 400));       // (not a double tap)
    sr.emit(w.join(' '), true);                       // mistake → the app stops the mic to say the word
    document.getElementById('mainBtn').click();       // …and the reciter taps Stop meanwhile
    await new Promise(r => setTimeout(r, 300));
    return { listening: __app.listening, sr: !!window.__sr, spoken: __spoken.length };
  });
  assert.deepStrictEqual(r, { listening: false, sr: false, spoken: 1 });
  await p.close();
});
test('screen off / tab hidden: listening pauses and carries on when the page is back', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    let vis = 'visible'; Object.defineProperty(document, 'visibilityState', { get: () => vis, configurable: true });
    await wait(50);
    vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); await wait(100);
    const hidden = { listening: __app.listening, sr: !!window.__sr };
    vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); await wait(100);
    await recite(sp(0, 4));
    return { hidden, listening: __app.listening, pos: __app.pos };
  });
  assert.deepStrictEqual(r, { hidden: { listening: false, sr: false }, listening: true, pos: 4 });
  await p.close();
});
test('a surah that fails to load shows a message instead of breaking', async () => {
  const p = await open({ unit: 'range', surah: 112, from: 1, to: 4 });
  await p.route('**/words/36.json*', r => r.abort());
  const r = await p.evaluate(async () => {
    const s = document.getElementById('surah'); s.value = 36; s.dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 3500));
    return { note: document.getElementById('note').textContent, sn: __app.S[0].sn, desc: document.getElementById('unitDesc').textContent };
  });
  assert.match(r.note, /Could not load/);
  assert.match(r.desc, /112:1/, 'the label still names the passage on screen');
  assert.strictEqual(r.sn, 112, 'the old passage is still usable');
  assert.deepStrictEqual(p.errs, []);
  await p.close();
});

test('a wrong interim guess that Chrome rewrites a moment later is not a mistake', async () => {
  const p = await open({ unit: 'range', surah: 67, from: 1, to: 2 });
  await startTasmi(p);
  const r = await p.evaluate(async () => {
    const sr = await (async () => { for (let i = 0; i < 100 && !window.__sr; i++) await new Promise(r => setTimeout(r, 10)); return window.__sr; })();
    const w = sp(0, 9).split(' '), bad = [...w]; bad[2] = 'الذين';
    for (let i = 1; i <= 9; i++) { sr.emit(bad.slice(0, i).join(' '), false); await new Promise(r => setTimeout(r, 60)); }   // wrong guess held ~0.4s
    sr.emit(w.join(' '), false); await new Promise(r => setTimeout(r, 900));                                                // …then corrected
    sr.emit(w.join(' '), true); await new Promise(r => setTimeout(r, 150));
    return { spoken: __spoken.length, pos: __app.pos };
  });
  assert.deepStrictEqual(r, { spoken: 0, pos: 9 });
  await p.close();
});

// ---------- ahkam (tajweed): marked against Husain bs's lengths, never a word mistake ----------
const { timed, windowsOf, fromWord } = require('./sounds');
/** an-Nasr with جَآءَ held `madd` frames, sent as the Mac server's windows */
async function sayNasr(p, madd) {
  const wins = windowsOf(timed(110, 1, 3, madd ? { 1: madd } : {}));
  return p.evaluate(async wins => {
    window.TasmiMac = window.TasmiMac || { setLive() {}, pause() {}, voice: () => null, modelState: () => 'on' };
    let shown = 0; const said0 = __spoken.length;
    // (the first window only makes it load the expected sounds)
    __tasmiWindow({ type: 'window', text: '', ph: '', ms: 300, via: 'server', model: 'sounds' }); await new Promise(r => setTimeout(r, 500));
    for (const w of wins) {
      __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, full: w.full, ms: 300, serverMs: 270, via: 'server', model: 'sounds' });
      if (document.getElementById('stopCard').className === 'show hk') shown++;
      await new Promise(r => setTimeout(r, 25));
    }
    await new Promise(r => setTimeout(r, 200));
    return { pos: __app.pos, n: __app.passage.length, marks: [...document.querySelectorAll('.w.hk')].map(x => +x.dataset.i), stop: __app.stop, spoken: __spoken.length - said0,
      wrong: __app.W.filter(w => w.everWrong).length, note: document.getElementById('hkNote').textContent, stats: document.getElementById('stats').textContent,
      title: document.getElementById('scTitle').textContent, shown };
  }, wins);
}
test('ahkam: a madd cut short is marked without stopping (switched off); said like Husain bs → nothing marked; in the result', async () => {
  const p = await open({ unit: 'range', surah: 110, from: 1, to: 3 });
  assert.strictEqual(await p.isChecked('#ahkamStop'), true, 'stops on ahkam by default');
  await p.evaluate(() => document.getElementById('ahkamStop').click());
  await startTasmi(p); await p.evaluate(() => { window.TasmiMac = { setLive() {}, pause() {}, voice: () => null, modelState: () => 'on' }; });
  const r = await sayNasr(p, 8);
  assert.deepStrictEqual([r.pos, r.wrong, r.spoken, r.stop, r.shown], [r.n, 0, 0, null, 0]);
  assert.deepStrictEqual(r.marks, [1]);
  assert.match(r.note, /Madd too short/); assert.match(r.note, /Husain bs about/);
  await p.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__clip = t; } } }); document.getElementById('copyLog').click(); });
  const inLog = JSON.parse(await p.evaluate(() => __clip)).ahkam;
  assert.ok(inLog.some(h => h[0] === '110:1' && h[2] === 'mut' && h[3] === false && h[4] < h[5]), 'the log says what was measured');
  await p.evaluate(() => document.querySelectorAll('.w')[1].click());
  assert.match(await p.evaluate(() => document.getElementById('wdBody').textContent), /Recited correctly.*Madd too short/);
  await p.evaluate(() => { document.getElementById('wdClose').click(); document.getElementById('doneBtn').click(); });
  assert.match(await p.evaluate(() => document.getElementById('sRev').textContent), /no mistakes.*Ahkam.*110:1.*Madd too short/);
  await p.evaluate(() => document.getElementById('sAgain').click()); await startTasmi(p);
  const ok = await sayNasr(p, 0);
  assert.deepStrictEqual([ok.pos, ok.wrong, ok.marks.length, ok.spoken], [ok.n, 0, 0, 0]); assert.match(ok.stats, /Ahkam right (\d+)\/\1/);
  await p.close();
});
test('ahkam: "Stop me on ahkam" → the card and the word, his place kept; ahkam off → nothing', async () => {
  for (const [stopOn, on] of [[true, true], [false, false]]) {
    const p = await open({ unit: 'range', surah: 110, from: 1, to: 3 });
    await p.evaluate(([s, o]) => { const c = (id, v) => { const e = document.getElementById(id); if (e.checked !== v) e.click(); }; c('ahkamStop', s); c('ahkamOn', o); }, [stopOn, on]);
    await startTasmi(p);
    const r = await sayNasr(p, 8);
    assert.strictEqual(r.wrong, 0);
    if (on) { assert.strictEqual(r.spoken, 1); assert.ok(r.shown >= 1, 'the card is seen'); assert.strictEqual(r.pos, r.n, 'his place is kept'); assert.match(r.title, /Madd too short · ayah 110:1/); }
    else assert.deepStrictEqual([r.marks.length, r.spoken, /Ahkam/.test(r.stats)], [0, 0, false]);
    await p.close();
  }
});

test('layout: nothing runs off the side at phone, tablet and desktop width — listening, stopped, self-check, result', async () => {
  for (const width of [320, 360, 390, 820, 1366]) {
    const p = await open({ unit: 'page', page: 50 }); await p.setViewportSize({ width, height: 760 });
    await p.evaluate(() => document.documentElement.classList.add('mac'));
    const off = () => p.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      return [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height && (r.right > vw + 1 || r.left < -1) && getComputedStyle(e).visibility !== 'hidden' && !e.closest('#log'); })
        .map(e => (e.id || e.className || e.tagName) + ' ' + Math.round(e.getBoundingClientRect().right) + '>' + vw).slice(0, 5);
    });
    assert.deepStrictEqual(await off(), [], `start ${width}`);
    assert.strictEqual(await p.evaluate(() => [...document.querySelectorAll('.ln')].filter(l => l.scrollWidth > l.clientWidth + 1).length), 0, `mushaf lines ${width}`);
    await startTasmi(p);
    await p.evaluate(async () => { const w = sp(0, 14).split(' '); w[9] = 'خطأ'; await recite(w.join(' ')); });
    assert.match((await state(p)).card, /show/); assert.deepStrictEqual(await off(), [], `stopped ${width}`);
    // the word on the card and what was said don't touch
    assert.ok(await p.evaluate(() => scWhy.getBoundingClientRect().top >= scWord.getBoundingClientRect().bottom - 1));
    await p.evaluate(() => { scGo.click(); doneBtn.click(); }); assert.deepStrictEqual(await off(), [], `result ${width}`);
    await p.evaluate(() => { sClose.click(); document.querySelector('#modeSeg [data-m=self]').click(); }); assert.deepStrictEqual(await off(), [], `self-check ${width}`);
    await p.close();
  }
});

test('who is listening is always said: on a Mac without the Quran model → a box with the way to the Mac page; the log says it too', async () => {
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36' });
  const go = async health => {
    const p = await ctx.newPage(); await p.addInitScript(FAKE_SR);
    if (health) await p.route('**/health', r => r.fulfill({ json: { ok: true, model: 'sounds', device: 'coreml', voice: 0, ...health } }));
    await p.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__clip = t; } } }); });
    await p.goto(base + '/site/index.html?test=1'); await p.waitForFunction(() => window.__app && __app.passage.length > 0); await p.waitForTimeout(200);
    return p;
  };
  const p = await go(null);
  assert.strictEqual(await p.isVisible('#gOnly'), true);
  assert.strictEqual(await p.getAttribute('#gOnly a', 'href'), 'http://localhost:8765/');
  await p.click('#gCopy'); assert.match(await p.evaluate(() => __clip), /^curl .*run-on-mac\.sh \| bash$/);
  for (const width of [320, 390, 1366]) { await p.setViewportSize({ width, height: 760 }); await p.waitForTimeout(300);   // (the lines are fitted 0.12 s after a resize)
    assert.strictEqual(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'fits ' + width); }
  await startTasmi(p); assert.strictEqual(await p.textContent('#status'), 'Listening · Google');
  await p.evaluate(() => document.getElementById('copyLog').click());
  const log = JSON.parse(await p.evaluate(() => __clip)); assert.match(log.model, /Google only/); assert.match(log.page, /index\.html/); assert.ok(log.version);
  const m = await go({ voiceError: 'ffmpeg is missing' });                              // the Mac page: no box; why his voice is not there
  assert.strictEqual(await m.isVisible('#gOnly'), false, 'no box on the Mac page'); assert.match(await m.textContent('#note'), /Husain bs's voice can't be played: ffmpeg is missing/);
  await startTasmi(m); assert.strictEqual(await m.textContent('#status'), 'Listening', 'the model has a moment to answer');
  // the first two requests for the model fail (the Mac is busy) → asked again, not left with Google
  const b = await ctx.newPage(); await b.addInitScript(FAKE_SR); let n = 0;
  await b.route('**/health', r => (++n <= 2 ? r.abort() : r.fulfill({ json: { ok: true, model: 'sounds', device: 'coreml', voice: 5 } })));
  await b.goto(base + '/site/index.html?test=1'); await b.waitForFunction(() => window.TasmiMac, null, { timeout: 8000 }); await b.waitForTimeout(100);
  assert.strictEqual(await b.isVisible('#gOnly'), false, 'the model answered at the third try'); assert.strictEqual(n, 3);
  // a mistake asks for its own word only; the hold of a joined word only for ahkam; a new version asks for a new clip
  const V = await b.evaluate(() => window.TASMI_V), clip = held => b.evaluate(h => TasmiMac.voice(2, 275, 28, h), held);
  assert.deepStrictEqual([await clip(false), await clip(true)], [`voice?sn=2&an=275&w=28&v=${V}`, `voice?sn=2&an=275&w=28&h=1&v=${V}`]);
  await ctx.close();
  const o = await open(); assert.strictEqual(await o.isVisible('#gOnly'), false, 'not on other devices'); await o.close();
});

test('ahkam: after a stop he recites on → the page is with him as soon as two words are heard again (v42: up to 8 s behind)', async () => {
  const tl = timed(110, 1, 3, { 1: 8 });
  const p = await open({ unit: 'range', surah: 110, from: 1, to: 3 }); await startTasmi(p);
  await p.evaluate(() => { window.TasmiMac = { setLive() {}, pause() {}, voice: () => null, modelState: () => 'on' }; });
  const send = w => p.evaluate(w => { __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, full: w.full, ms: 300, via: 'server', model: 'sounds' }); return { pos: __app.pos, stop: __app.stop && __app.stop.kind }; }, w);
  await send({ ph: '' }); await p.waitForTimeout(500);
  let s = {}; for (const w of windowsOf(tl)) { s = await send(w); if (s.stop) break; }
  assert.strictEqual(s.stop, 'hk'); const at = s.pos; await p.waitForTimeout(150);
  // heard again from 3 words on; each window as the Mac sends them, 0.3 s apart
  const rest = fromWord(tl, at + 3), first = tl[2].find(u => u[0] >= at + 3), two = tl[2].find(u => u[0] >= first[0] + 2);
  const heardAt = (two[1] - first[1]) * 0.04; let caught = null;
  for (const w of windowsOf(rest)) { const x = await send({ ...w, full: false }); if (x.pos > at) { caught = { t: w.t, pos: x.pos }; break; } await p.waitForTimeout(300); }
  assert.ok(caught && caught.pos >= at + 3, 'straight to where he is: ' + JSON.stringify([at, caught]));
  assert.ok(caught.t <= heardAt + 1, `heard two words at ${heardAt.toFixed(1)} s, followed at ${caught.t.toFixed(1)} s`);
  await p.close();
});

test('the whole part fits on the screen: safha, ayah, ruba (a page at a time) — nothing scrolls, both edges of the page straight', async () => {
  const p = await open();
  for (const [w, h] of [[1440, 780], [1280, 620], [820, 1100], [390, 780], [360, 600]]) for (const set of [{ unit: 'page', page: 4 }, { unit: 'page', page: 604 }, { unit: 'page', page: 1 }, { unit: 'ruba', para: 1, ruba: 2 }]) {
    await p.setViewportSize({ width: w, height: h }); await choose(p, set); await p.waitForTimeout(150);
    const r = await p.evaluate(() => {
      const c = document.querySelector('.sheet.on').getBoundingClientRect(), bar = document.querySelector('.bar-b').getBoundingClientRect();
      const L = [...document.querySelectorAll('.sheet.on .ln')].map(l => ({ c: l.className, a: l.firstElementChild.getBoundingClientRect(), z: l.lastElementChild.getBoundingClientRect(), y: l.getBoundingClientRect() }));
      const full = L.filter(l => l.c === 'ln'), sp = k => k.length ? Math.max(...k) - Math.min(...k) : 0;
      return { scroll: [document.documentElement.scrollHeight - innerHeight, document.documentElement.scrollWidth - innerWidth], under: c.bottom - bar.top,
        out: L.filter(l => l.y.bottom > c.bottom + 1 || l.y.top < c.top - 1 || l.a.right > c.right + 1 || l.z.left < c.left - 1).length, edges: [sp(full.map(l => l.a.right)), sp(full.map(l => l.z.left))] };
    });
    const at = `${w}×${h} ${JSON.stringify(set)} ${JSON.stringify(r)}`;
    assert.ok(r.scroll[0] <= 0 && r.scroll[1] <= 0 && r.under <= 1 && r.out === 0, at); assert.ok(r.edges[0] <= 1.5 && r.edges[1] <= 1.5, 'edges ' + at);
  }
  assert.deepStrictEqual(p.errs, []); await p.close();
});

test("the printed mushaf's own letters: each word its drawing, faulty coloured ones plain; Mask switch hides and shows the ayat", async () => {
  const p = await open(); const asked = [];
  await p.unroute('**/verses.quran.foundation/**');
  await p.route('**/verses.quran.foundation/**', r => { asked.push(r.request().url()); return r.fulfill({ path: require('path').join(__dirname, '../site/fonts/amiri-quran-arabic-400-normal.woff2'), headers: { 'access-control-allow-origin': '*' } }); });
  await choose(p, { unit: 'page', page: 4 }); await p.waitForSelector('.sheet.on.qcf');
  const r = await p.evaluate(async () => {
    const g = (await (await fetch('glyphs.json')).json())[1][23].split('|'), at = wi(2, 24), w = [...document.querySelectorAll('.w')];
    return { ok: g.slice(0, -1).every((c, k) => w[at + k].textContent === c.replace('~', '')), n: g.length - 1 === __app.S.at(-1).d.length, plain: w[at + g.findIndex(c => c[0] === '~')].firstChild.style.fontFamily, end: w.at(-1).nextElementSibling.textContent === g.at(-1), label: w[0].getAttribute('aria-label') };
  });
  assert.deepStrictEqual({ ...r, plain: /qcf-v2-4/.test(r.plain), label: r.label.length > 4 }, { ok: true, n: true, plain: true, end: true, label: true });
  assert.ok(asked.some(u => /v4\/colrv1\/woff2\/p4\./.test(u)) && asked.some(u => /v2\/woff2\/p4\./.test(u)), asked.join());
  const seen = () => p.evaluate(() => [getComputedStyle(document.querySelector('.w.p i')).opacity, maskBtn.getAttribute('aria-checked')]);
  await p.waitForTimeout(250); assert.deepStrictEqual(await seen(), ['0', 'true']);
  await p.click('#maskBtn'); await p.waitForTimeout(250); assert.deepStrictEqual(await seen(), ['1', 'false']);
  await p.reload(); await p.waitForFunction(() => window.__app && __app.passage.length); assert.strictEqual(await p.getAttribute('#maskBtn', 'aria-checked'), 'false', 'remembered');
  await p.close();
});

/** the sounds model's windows into the page, ms apart; stops at the first card (or not) */
const live = (p, wins, ms, through) => p.evaluate(async ([wins, ms, through]) => {
  for (const w of wins) { __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, full: w.full, ms: 300, via: 'server', model: 'sounds' }); await new Promise(r => setTimeout(r, ms)); if (!through && __app.stop) break; }
  return { pos: __app.pos, n: __app.passage.length, stop: __app.stop && __app.stop.i, first: [__app.S[0].sn, __app.S[0].an], wrong: __app.W.map((w, i) => (w.everWrong ? i : -1)).filter(i => i >= 0), ok: __app.W.map((w, i) => (w.st === 'ok' ? i : -1)).filter(i => i >= 0),
    title: scTitle.textContent, muta: scMuta.hidden ? '' : scMuta.textContent, heard: heard.innerHTML, listening: __app.listening, desc: unitDesc.textContent };
}, [wins, ms, through]);
const withMac = async (p, ahkam) => {
  await p.evaluate(a => { window.TasmiMac = { setLive() {}, pause() {}, voice: () => null, modelState: () => 'on' }; if (!a && ahkamOn.checked) ahkamOn.click(); }, ahkam);
  await startTasmi(p); await live(p, [{ ph: '' }], 700, true);
};

test('a mistake he reads on after: only that word is marked, the right words after it are kept, his place goes on', async () => {
  const p = await open({ unit: 'page', page: 3 }); await withMac(p);
  // 2:6, the 6th word said as another; by the time it is stopped he is some words further
  const at = await p.evaluate(() => wi(2, 6, 5)), wins = windowsOf(timed(2, 6, 7, { 5: () => 'ءَكرَمتَهُم' }));
  const late = wins.filter((_, i) => i % 7 === 6);         // (checks 2 s apart: he has read on meanwhile)
  const r = await live(p, late, 60);
  assert.deepStrictEqual([r.stop, r.wrong], [at, [at]], JSON.stringify(r));
  assert.ok(r.pos > at + 1, `on from the last word said right: ${r.pos}, not back to ${at}`);
  assert.ok(Array.from({ length: r.pos - at - 1 }, (_, k) => at + 1 + k).every(i => r.ok.includes(i)), 'the right words after it are green');
  assert.match(r.heard, /<b>/, 'the live line shows it red too');
  await p.close();
});

test('the button that chooses what to recite says so, and a safha, a ruba and an ayah chosen there are shown', async () => {
  for (const viewport of [{ width: 1366, height: 700 }, { width: 360, height: 640 }]) {
    const p = await open({ unit: 'page', page: 1 }); await p.setViewportSize(viewport);
    const seen = await p.evaluate(() => { const b = unitDesc.getBoundingClientRect(), t = getComputedStyle(unitDesc, '::before').content; return { t, ok: b.left >= 0 && b.right <= innerWidth && b.height >= 40 && unitDesc.scrollWidth <= unitDesc.clientWidth + 1, fits: document.documentElement.scrollHeight <= innerHeight }; });
    assert.match(seen.t, /Choose what to recite/); assert.ok(seen.ok && seen.fits, JSON.stringify(seen));
    for (const [unit, set, first] of [['page', ['#page', '50'], [3, 1]], ['ruba', ['#para', '2'], [2, 142]], ['ayah', ['#ayah', '255'], [2, 255]]]) {
      await p.click('#unitDesc'); await p.selectOption('#unit', unit); if (unit === 'ayah') await p.selectOption('#surah', '2');
      await p.fill(set[0], set[1]); await p.press(set[0], 'Tab'); await p.click('#goDlg .btn.main');
      await p.waitForFunction(f => __app.S[0].sn === f[0] && __app.S[0].an === f[1], first, { timeout: 5000 });
    }
    await p.close();
  }
});

test('a longer skip: one correction; if he goes on all the same, the page goes to where he is in one step', async () => {
  const p = await open({ unit: 'range', surah: 110, from: 1, to: 3 }); await withMac(p);
  const tl = timed(110, 1, 3), a = await live(p, windowsOf(tl).filter(w => w.t < tl[2][3][1] * 0.04), 20); assert.strictEqual(a.stop, null);
  const wins = windowsOf(fromWord(tl, 11)).map(w => ({ ...w, full: false }));
  const r = await live(p, wins, 200), first = r.stop; assert.ok(first != null && first <= 4, JSON.stringify(r));
  const e = await p.evaluate(async wins => {
    let cards = 0, was = __app.stop;
    for (const w of wins) { __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, full: false, ms: 300, via: 'server', model: 'sounds' }); await new Promise(r => setTimeout(r, 200)); if (__app.stop && __app.stop !== was) cards++; was = __app.stop; }
    return { cards, pos: __app.pos, n: __app.passage.length, st: __app.W.map(w => w.st) };
  }, wins);
  assert.ok(e.cards === 0 && e.pos === e.n, JSON.stringify(e)); assert.ok(e.st.slice(first, 11).every(s => s === 'ms') && e.st.slice(11).every(s => s === 'ok'), JSON.stringify(e));
  await p.close();
});

test('auto page: the end of safha 3, then he goes on with 2:17 → safha 4 by itself, the microphone still on', async () => {
  const p = await open({ unit: 'page', page: 3 }); await withMac(p);
  const r = await live(p, windowsOf(timed(2, 6, 19)), 45, true);
  assert.deepStrictEqual([r.first, r.listening], [[2, 17], true], JSON.stringify({ ...r, ok: 0 }));
  assert.match(r.desc, /Safha 4/); assert.ok(r.pos > 8 && r.wrong.length === 0, JSON.stringify([r.pos, r.wrong]));
  await p.close();
});

/** pieces of recitation one after the other: each [timed, from word, to word] */
const joined = parts => { let at = 0; const out = []; for (const [tl, a, b] of parts) { const st = tl[2].find(u => u[0] >= (a || 0))[1], e = b == null ? null : tl[2].find(u => u[0] >= b), end = e ? e[1] : tl[1] - 40; for (const [c, t] of tl[0]) if (t >= st && t < end) out.push([c, t - st + at]); at += end - st; } return [out, at + 40]; };

test('during a tasmi the page never leaves its part: into 3:10, or a whole other surah — told as a mistake; the part is finished first', async () => {
  const p = await open({ unit: 'page', page: 3 }); await withMac(p);
  const n = tl => tl[2].length && tl;
  // 2:6 up to "kafaru", then on as in 3:10–11 (15 s), and then all of surah 78's start
  const a = await live(p, windowsOf(joined([[n(timed(2, 6, 6)), 0, 3], [timed(3, 10, 11), 3], [timed(78, 1, 9), 0]])), 35, true);
  assert.deepStrictEqual(a.first, [2, 6], JSON.stringify(a)); assert.ok(a.wrong.length === 1 && a.wrong[0] === 3 && a.stop === 3, JSON.stringify(a)); assert.match(a.title, /Mutashabihat/); assert.match(a.muta, /3:1[01]/); assert.match(a.desc, /Safha 3/);
  // paused in between and gone on with: the same
  const b = await live(p, windowsOf(timed(36, 1, 8)), 35, true); assert.deepStrictEqual(b.first, [2, 6], JSON.stringify(b));
  // he comes back to the word: on with the part, as if nothing had happened
  const d = await live(p, windowsOf(fromWord(timed(2, 6, 7), 3)), 35, true); assert.ok(d.pos >= 10 && d.stop === null && d.wrong.length === 1, JSON.stringify(d));
  // finished — and then something else altogether: the page still doesn't jump by itself (the microphone button is for that)
  await p.evaluate(() => { __app.setPos(__app.passage.length); });
  const c = await live(p, windowsOf(timed(36, 1, 8)), 35, true); assert.deepStrictEqual(c.first, [2, 6], JSON.stringify(c));
  assert.ok(await p.isVisible('#seekBtn'), 'finished: the button is back'); assert.deepStrictEqual(p.errs, []); await p.close();
});

test('the microphone button (Quran model): hold, recite, let go → that ayah opens and is shown; tasmi starts from it; no button during a tasmi', async () => {
  const p = await open({ unit: 'page', page: 3 });
  await p.evaluate(() => { window.__live = []; window.TasmiMac = { setLive(x) { __live.push(x); }, pause() {}, voice: () => null, modelState: () => 'on' }; });
  const hold = async wins => {
    const b = await p.locator('#seekBtn').boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down(); await p.waitForTimeout(700);
    await live(p, wins, 60, true); const box = await p.textContent('#seekTitle'); await p.mouse.up(); await p.waitForFunction(() => seekBox.hidden, null, { timeout: 5000 }); await p.waitForTimeout(500); return box;
  };
  assert.match(await hold(windowsOf(timed(36, 20, 21))), /Found.*36:20.*let go/);
  const r = await p.evaluate(() => ({ at: here(), shown: document.querySelectorAll('.w.p.found').length, n: __app.S.find(a => a.sn === 36 && a.an === 20).d.length, note: note.textContent, listening: __app.listening, live: __live.at(-1), desc: unitDesc.textContent }));
  assert.deepStrictEqual([r.at, r.shown, r.listening, r.live], ['36:20', r.n, true, true], JSON.stringify(r)); assert.match(r.note, /36:20 is open and your test has started/);
  // masked like the rest; the Mask button shows it, and hides it again
  const seen = () => p.evaluate(() => [...new Set([...document.querySelectorAll('.w.found i')].map(x => getComputedStyle(x).opacity))]), mask = async () => { await p.click('#maskBtn'); await p.waitForTimeout(300); };
  assert.deepStrictEqual(await seen(), ['0']); await mask(); assert.deepStrictEqual(await seen(), ['1']); await mask(); assert.deepStrictEqual(await seen(), ['0']); assert.match(r.desc, /From.*36:20.*Finish/);
  // he goes on from 36:22 (he has said 20 and 21 already): the test begins there, a mistake is caught, and Finish gives its result
  const u = await live(p, windowsOf(timed(36, 22, 24)), 40, true); assert.deepStrictEqual([u.wrong, await p.evaluate(() => here())], [[], '36:25'], JSON.stringify(u)); assert.ok(!(await p.isVisible('#seekBtn')), 'no button during a test');
  await p.click('#doneBtn'); const res = await p.evaluate(() => [sRange.textContent, sBig.textContent, sRev.textContent]); assert.match(res[0], /From .*36:20 to .*36:24/); assert.match(res[1], /0Mistakes.*3Ayat/); await p.evaluate(() => sumDlg.close());
  // the same words in several ayat: a card for each, with the ayah before and after; he chooses
  await hold(windowsOf(timed(54, 17, 17))); await p.waitForSelector('#pickDlg[open]');
  const cards = await p.evaluate(() => [...document.querySelectorAll('.pk')].map(c => [c.dataset.a, c.querySelectorAll('.pk-t').length, c.querySelector('.pk-t .n').textContent, c.querySelector('.pk-a .n').textContent]));
  assert.deepStrictEqual(cards, [['54:17', 2, '16', '17'], ['54:22', 2, '21', '22'], ['54:32', 2, '31', '32'], ['54:40', 2, '39', '40']]);
  await p.click('.pk[data-a="54:32"]'); await p.waitForFunction(() => /54:32 is open/.test(note.textContent)); assert.ok(!(await p.evaluate(() => pickDlg.open)));
  // a card tapped: the test starts there. He begins that ayah again, and slips in the next one
  const m = await live(p, windowsOf(timed(54, 32, 34, { 7: () => 'كَفَرَت' })), 40); assert.deepStrictEqual(m.wrong.length, 1, JSON.stringify(m)); assert.strictEqual(await p.evaluate(() => here(__app.stop.i)), '54:33');
  await p.click('#doneBtn'); assert.match(await p.textContent('#sBig'), /1Mistakes/); await p.evaluate(() => sumDlg.close());
  // all 31 of Ar-Rahman
  await hold(windowsOf(timed(55, 13, 13))); await p.waitForSelector('#pickDlg[open]'); assert.strictEqual(await p.locator('.pk').count(), 31); await p.keyboard.press('Escape');
  // over the end of the pages loaded (ten): the same test goes on, and the result has it all
  await hold(windowsOf(timed(78, 1, 3))); await p.evaluate(() => { __app.setPos(__app.passage.length - __app.S.at(-1).d.length); }); const last = await p.evaluate(() => { const a = __app.S.at(-1); return [a.sn, a.an, a.d.length]; });
  const nx = await p.evaluate(async ([sn, an]) => { const n = (await (await fetch(`words/${sn}.json`)).json()).length; return an < n ? [sn, an + 1] : [sn + 1, 1]; }, last);
  const e = await live(p, windowsOf(joined([[timed(last[0], last[1], last[1]), 0], [timed(nx[0], nx[1], nx[1] + 2), 0]])), 60, true);
  assert.deepStrictEqual(e.first[0], nx[0], JSON.stringify([last, nx, e])); assert.ok(e.pos > 3 && e.listening, JSON.stringify(e)); await p.click('#doneBtn'); assert.match(await p.textContent('#sRange'), /From .*78:1 to/);
  assert.deepStrictEqual(p.errs, []); await p.close();
});

test('the microphone button on the website (Google only): hold or tap, Ayat al-Kursi opens; nothing heard → it says so', async () => {
  const p = await open({ unit: 'page', page: 3 }); await p.context().grantPermissions(['microphone']);
  const kursi = await p.evaluate(() => fetch('words/2.json').then(r => r.json()).then(d => d[254].i.slice(0, 9).flat().join(' ')));
  const first = () => p.evaluate(() => here());
  const press = async ms => { const b = await p.locator('#seekBtn').boundingBox(); await p.mouse.move(b.x + 9, b.y + 9); await p.mouse.down(); await p.waitForTimeout(ms); };
  await press(600); await p.evaluate(t => recite('اعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم ' + t, { final: false }), kursi); await p.mouse.up();
  await p.waitForFunction(() => /is open/.test(note.textContent), null, { timeout: 6000 }); assert.strictEqual(await first(), '2:255');
  // he goes on in the same ayah, and leaves out words: the test catches it; Finish
  const W255 = await p.evaluate(() => __app.S.find(a => a.sn === 2 && a.an === 255).i); await p.evaluate(t => recite(t), W255.slice(9, 20).flat().join(' '));
  assert.ok(await p.evaluate(() => __app.pos === wi(2, 255, 20) && !__app.W.some(w => w.everWrong)), await p.evaluate(() => JSON.stringify([here(), __app.pos, wi(2, 255), __app.W.findIndex(w => w.everWrong)])));
  await p.evaluate(t => recite(t), W255.slice(23, 32).flat().join(' ')); assert.strictEqual(await p.evaluate(() => __app.stop && __app.stop.i - wi(2, 255)), 20);
  await p.click('#doneBtn'); assert.match(await p.textContent('#sBig'), /1Mistakes/); await p.evaluate(() => sumDlg.close());
  // a tap: it listens until it is sure
  await press(60); await p.mouse.up(); await p.waitForTimeout(200); assert.match(await p.textContent('#seekTitle'), /Listening/);
  await p.evaluate(() => recite('قل هو الله احد الله الصمد', { final: false })); await p.waitForFunction(() => /112:1 is open and your test/.test(note.textContent), null, { timeout: 6000 }); assert.strictEqual(await first(), '112:1'); assert.ok(await p.isVisible('#seekBtn'), 'nothing recited yet: he can look for another one');
  await press(700); await p.mouse.up(); await p.waitForFunction(() => /didn.t hear/.test(note.textContent), null, { timeout: 6000 }); assert.strictEqual(await first(), '112:1');
  // the keyboard: hold space
  await p.focus('#seekBtn'); await p.keyboard.down(' '); await p.waitForTimeout(600); await p.evaluate(() => recite('الم نشرح لك صدرك ووضعنا عنك وزرك', { final: false })); await p.keyboard.up(' ');
  await p.waitForFunction(() => /94:1 is open/.test(note.textContent), null, { timeout: 6000 }); assert.deepStrictEqual(p.errs, []); await p.close();
});

test('auto page: switched off, the page stays', async () => {
  const p = await open({ unit: 'page', page: 3 }); await p.evaluate(() => autoPage.click()); await withMac(p);
  const r = await live(p, windowsOf(timed(2, 14, 18)), 20, true); assert.deepStrictEqual(r.first, [2, 6]); await p.close();
});

test('mutashabihat: 2:136 said with the word of 3:84 → the card shows both ayat', async () => {
  const p = await open({ unit: 'ayah', surah: 2, ayah: 136 }); await withMac(p);
  const r = await live(p, windowsOf(timed(2, 136, 136, { 5: raw => raw.replace('ءِلَ', 'عَلَ') })), 30); await p.waitForTimeout(300);
  const card = await p.evaluate(() => scMuta.hidden ? '' : scMuta.textContent);
  assert.match(card, /3:84/, JSON.stringify(r)); assert.match(card, /2:136/); await p.close();
});

test('Allah thick or thin: 112:1 is thick — said thin: marked, with the reason; said thick: right. Tapping a word tells both', async () => {
  const tl = timed(112, 1, 2), at = tl[0].filter((x, i, a) => x[0] === 'ل' && a[i + 1] && a[i + 1][0] === 'ل' && a[i + 2][0] === 'َ').map(x => x[1]);
  for (const [p1, ok] of [[0.03, false], [0.97, true]]) {
    const p = await open({ unit: 'range', surah: 112, from: 1, to: 2 }); await p.evaluate(() => ahkamStop.click()); await withMac(p, true);
    const wins = windowsOf(tl).map(w => { const f1 = Math.floor(w.t / 0.04 + 1e-6), f0 = Math.max(0, f1 - 150); return { ...w, hv: at.filter(f => f >= f0 && f + 25 < f1).map((f, i) => [f - f0, i ? 0.9 : p1]) }; });
    const r = await p.evaluate(async wins => {
      for (const w of wins) { __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, hv: w.hv, full: w.full, ms: 300, via: 'server', model: 'sounds' }); await new Promise(r => setTimeout(r, 60)); }
      return { hk: (__app.W[2].hk || []).filter(h => h.kind === 'alT').map(h => h.ok), st: __app.W[2].st, note: hkNote.textContent };
    }, wins);
    assert.deepStrictEqual([r.hk, r.st], [[ok], 'ok'], JSON.stringify(r)); if (!ok) assert.match(r.note, /Allah thick.*you said it thin/);
    await p.click('.w[data-i="2"]'); assert.match(await p.textContent('#wdBody'), ok ? /✓ Allah thick/ : /you said it thin/i); await p.close();
  }
  const p = await open({ unit: 'ayah', surah: 2, ayah: 22 }); await p.click('#maskBtn');
  const say = async k => { await p.click(`.w[data-i="${k}"]`); const t = await p.textContent('#wdBody'); await p.evaluate(() => wordDlg.close()); return t; };
  const i = await p.evaluate(() => __app.S[0].d.findIndex(w => w.replace(/[^\u0621-\u064a]/g, '') === 'لله')); assert.match(await say(i), /Allah thin/);
  assert.match(await say(3), /ر thick/); await p.close();
});

test('makharij off: a sound-alike letter is no mistake; on: it is. Another word is a mistake either way', async () => {
  for (const [mk, raw, stops] of [[true, r => r.replace('ذ', 'ز'), true], [false, r => r.replace('ذ', 'ز'), false], [false, () => 'ءَكرَمتَهُم', true]]) {
    const p = await open({ unit: 'ayah', surah: 2, ayah: 6 }); if (!mk) await p.evaluate(() => makharijOn.click()); await withMac(p);
    const r = await live(p, windowsOf(timed(2, 6, 6, { 5: raw })), 30);
    assert.strictEqual(r.stop != null, stops, JSON.stringify([mk, String(raw), r.stop, r.title, r.pos])); await p.close();
  }
});

test('my lehja: "I said it right" → that sound in that word is right from then on, after two words everywhere; Forget clears it', async () => {
  const p = await open({ unit: 'ayah', surah: 2, ayah: 6 }); await withMac(p);
  const say = o => windowsOf(timed(2, 6, 6, o)), z = r => r.replace('ذ', 'ز');
  let r = await live(p, say({ 5: z }), 30); assert.strictEqual(r.stop, 5);
  await p.waitForTimeout(500); await p.click('#scRight');
  await p.evaluate(() => { doneBtn.click(); sAgain.click(); }); await startTasmi(p); await live(p, [{ ph: '' }], 500, true);
  r = await live(p, say({ 5: z }), 30); assert.deepStrictEqual([r.stop, r.pos], [null, r.n], 'not stopped on it again');
  // the same sound in another word still is, once
  await p.evaluate(() => { doneBtn.click(); sAgain.click(); }); await startTasmi(p); await live(p, [{ ph: '' }], 500, true);
  r = await live(p, say({ 8: z }), 30); assert.strictEqual(r.stop, 8); await p.waitForTimeout(500); await p.click('#scRight');
  assert.strictEqual(await p.evaluate(() => JSON.parse(localStorage['tasmi.lehja']).length), 2); assert.match(await p.textContent('#lehjaTxt'), /2 words/);
  await p.evaluate(() => lehjaClear.click()); assert.strictEqual(await p.evaluate(() => lehja.hidden), true);
  assert.deepStrictEqual(p.errs, []); await p.close();
});

test('the correction in Husain\'s voice: only the word itself is asked for — with its hold when it is for ahkam', async () => {
  const go = async (hk) => {
    const p = await open({ unit: 'range', surah: 110, from: 1, to: 3 }); await startTasmi(p);
    await p.evaluate(() => { window.__asked = []; delete window.__spoken;
      window.TasmiMac = { setLive() {}, pause() {}, voice: (...x) => { __asked.push(x); return null; }, modelState: () => 'on' }; });
    const tl = hk ? timed(110, 1, 3, { 1: 8 }) : fromWord(timed(110, 1, 3), 2);     // (from the 3rd word: two skipped)
    const r = await p.evaluate(async wins => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      __tasmiWindow({ type: 'window', text: '', ph: '', ms: 300, via: 'server', model: 'sounds' }); await wait(500);
      for (const w of wins) { if (__app.stop) break; __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, full: w.full, ms: 300, via: 'server', model: 'sounds' }); await wait(200); }
      const [ai, k] = __app.passage[__app.stop.i]; return { kind: __app.stop.kind, asked: __asked, at: [110, ai + 1, k] };
    }, windowsOf(tl));
    await p.close(); return r;
  };
  const [w, h] = await Promise.all([go(false), go(true)]);
  assert.notStrictEqual(w.kind, 'hk'); assert.deepStrictEqual(w.asked, [[...w.at, false]]);
  assert.strictEqual(h.kind, 'hk'); assert.deepStrictEqual(h.asked, [[...h.at, true]]);
});

test('ahkam: he recites on while the correction is said (microphone off) → those words are not "skipped"; a real skip later is', async () => {
  const tl = timed(110, 1, 3, { 1: 8 });
  for (const cut of ['on', 'skip']) {
    const p = await open({ unit: 'range', surah: 110, from: 1, to: 3 }); await startTasmi(p);
    await p.evaluate(() => { window.TasmiMac = { setLive() {}, pause() {}, voice: () => null, modelState: () => 'on' }; });
    const wins = windowsOf(tl);
    const r = await p.evaluate(async ([wins, cut]) => {
      const wait = ms => new Promise(r => setTimeout(r, ms)), send = w => __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, full: w.full, ms: 300, via: 'server', model: 'sounds' });
      send({ ph: '' }); await wait(500);
      let i = 0; for (; i < wins.length && !__app.stop; i++) { send(wins[i]); await wait(25); }
      const at = __app.pos, title = document.getElementById('scTitle').textContent;
      await wait(150);
      return { i, at, title };
    }, [wins, cut]);
    assert.match(r.title, /Madd too short/);
    // after it: heard again from 2 words on (said while the microphone was off) — or from 9 words on (a real skip)
    const after = windowsOf(fromWord(tl, r.at + (cut === 'on' ? 2 : 9)));
    const e = await p.evaluate(async wins => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      for (const w of wins) { __tasmiWindow({ type: 'window', text: '', ph: w.ph, lp: w.lp, full: false, ms: 300, via: 'server', model: 'sounds' }); await wait(200); if (document.getElementById('stopCard').className === 'show') break; }
      return { pos: __app.pos, n: __app.passage.length, wrong: __app.W.map((w, i) => (w.everWrong ? i : -1)).filter(i => i >= 0) };
    }, after);
    if (cut === 'on') assert.deepStrictEqual([e.pos, e.wrong], [e.n, []]); else assert.ok(e.wrong.length === 1, 'a real skip is still caught ' + JSON.stringify(e));
    await p.close();
  }
});
