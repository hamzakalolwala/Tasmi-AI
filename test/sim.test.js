// Simulation of how Chrome's recogniser really behaves while someone recites a whole passage: words arrive one by one,
// short pauses between phrases, a long silence ends the session, every start() beeps on Android, and Android repeats
// earlier words in later results. node --test test/sim.test.js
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

// one microphone, one speaker; a recogniser session hears it only while it is running
const SIM = (flavour, opt = {}) => {
  const T = { word: 60, endpoint: 350, silence: opt.silence || 2500, ready: opt.ready || 0 };    // ms: between words, pause that ends a phrase, silence that ends a session
  const sim = window.__sim = { starts: 0, flavour, sessions: [], heardWhileOff: 0, T };
  let active = null;
  class FakeSR {
    constructor() { this.continuous = false; this.interimResults = false; this.lang = ''; }
    start() {
      if (active) throw Object.assign(new Error('already started'), { name: 'InvalidStateError' });
      sim.starts++; active = this; this.res = []; this.cur = null; this.quietSince = Date.now(); this.alive = true; this.startedAt = Date.now();
      sim.sessions.push({ continuous: this.continuous });
      this.tick = setInterval(() => {          // ends the session after silence (and after one phrase if not continuous)
        if (!this.alive || this.cur) return;
        if (Date.now() - this.quietSince > T.silence) this._end(this.res.length ? null : 'no-speech');
      }, 50);
    }
    stop() { this._end(null); }
    abort() { this._end('aborted'); }
    _end(err) {
      if (!this.alive) return; this.alive = false; clearInterval(this.tick);
      if (active === this) active = null;
      setTimeout(() => { if (err) this.onerror && this.onerror({ error: err }); this.onend && this.onend(); }, 0);
    }
    _emit() {
      const list = this.res.map(r => Object.assign([{ transcript: r.t, confidence: r.f ? 0.9 : 0 }], { isFinal: r.f }));
      this.onresult && this.onresult({ resultIndex: Math.max(0, this.res.findIndex(r => !r.f)), results: list });
    }
    word(w) {                                    // the reciter says one word
      if (Date.now() - this.startedAt < T.ready) { sim.heardWhileOff++; return; }   // not listening yet
      this.quietSince = Date.now();
      if (!this.cur) { this.cur = { t: '', f: false }; this.res.push(this.cur); }
      this.cur.t = (this.cur.t + ' ' + w).trim();
      if (flavour === 'android' && this.res.length > 1) {   // Android: a later result repeats the earlier finals
        this.cur.shown = this.res.slice(0, -1).map(r => r.own || r.t).join(' ') + ' ' + this.cur.t;
      }
      this._emitCur();
    }
    _emitCur() {
      if (flavour === 'android' && this.cur.shown) { const own = this.cur.t; this.cur.own = own; this.cur.t = this.cur.shown; this._emit(); this.cur.t = own; }
      else this._emit();
    }
    pause() {                                    // a short pause: the phrase becomes final
      if (!this.cur) return;
      this.cur.f = true;
      if (flavour === 'android' && this.cur.shown) { this.cur.own = this.cur.t; this.cur.t = this.cur.shown; }
      this._emit(); this.cur = null; this.quietSince = Date.now();
      if (!this.continuous) this._end(null);    // one phrase per session
    }
  }
  window.SpeechRecognition = window.webkitSpeechRecognition = FakeSR;
  window.__spoken = [];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  /** the reciter recites phrases (arrays of words) with natural pauses, whatever the app is doing */
  window.__word = w => { if (active) active.word(w); else sim.heardWhileOff++; };
  window.__endpoint = () => { if (active) active.pause(); };
  window.reciteAll = async phrases => {
    for (const ph of phrases) {
      for (const w of ph) { if (active) active.word(w); else sim.heardWhileOff++; await wait(T.word); }
      await wait(T.endpoint); if (active) active.pause();
      await wait(150);
      // after a correction the reciter waits for the app to listen again
      for (let i = 0; i < 100 && !active; i++) await wait(20);
    }
    await wait(300);
  };
};

async function open(flavour, set, opt) {
  const page = await browser.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e))); page.errs = errs;
  await page.addInitScript(() => { try { if (!sessionStorage.__cleared) { localStorage.clear(); sessionStorage.__cleared = 1; } } catch (e) {} });
  await page.addInitScript({ content: `(${SIM})(${JSON.stringify(flavour)}, ${JSON.stringify(opt || {})});` });
  await page.goto(base + '/site/index.html?test=1&quiet=8000');
  await page.waitForFunction(() => window.__app && window.__app.passage.length > 0);
  await page.evaluate(async set => {
    for (const [k, v] of Object.entries(set)) document.getElementById(k).value = v;
    document.getElementById('unit').dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 400));
    // phrases of an ayah split at about 6 words, as a reciter breathes
    window.phrasesOf = (a, b) => {
      const out = []; let cur = [], ai = null;
      for (let i = a; i < b; i++) {
        const [x, k] = __app.passage[i];
        if (ai !== null && (x !== ai || cur.length >= 6)) { out.push(cur); cur = []; }
        ai = x; cur.push(...[].concat(__app.S[x].i[k]));
      }
      if (cur.length) out.push(cur);
      return out;
    };
  }, set);
  await page.click('#mainBtn');
  return page;
}
const result = p => p.evaluate(() => ({ starts: __sim.starts, lost: __sim.heardWhileOff, pos: __app.pos, n: __app.passage.length,
  st: __app.W.map(w => w.st), spoken: [...__spoken], listening: __app.listening, mistakes: +document.querySelector('#stats').textContent.match(/Mistakes (\d+)/)[1] }));

for (const flavour of ['desktop', 'android']) {
  test(`${flavour}: a whole page recited with pauses → one microphone session, no beeps between phrases, all green`, async () => {
    const p = await open(flavour, { unit: 'page', page: 3 });
    await p.evaluate(async () => { await reciteAll(phrasesOf(0, __app.passage.length)); });
    const r = await result(p);
    assert.deepStrictEqual(p.errs, []);
    assert.deepStrictEqual(r.spoken, [], 'no false stops');
    assert.strictEqual(r.pos, r.n, 'reached the end');
    assert.ok(r.st.every(x => x === 'ok'), JSON.stringify(r.st));
    assert.strictEqual(r.lost, 0, 'no words said while the mic was off');
    assert.strictEqual(r.starts, 1, 'the microphone was started once (each start beeps on Android)');
    await p.close();
  });

  test(`${flavour}: a mistake is corrected once, stays counted, and is not erased by later recitation`, async () => {
    const p = await open(flavour, { unit: 'range', surah: 2, from: 2, to: 5 });
    const r0 = await p.evaluate(async () => {
      const ph = phrasesOf(0, __app.passage.length), bad = ph.map(x => [...x]);
      bad[0][3] = 'شك';                                     // ذلك الكتاب لا شك …
      await reciteAll([bad[0]]);
      const afterStop = { pos: __app.pos, spoken: __spoken.length };
      // the reciter restarts the ayah from its beginning, then carries on to the end
      await reciteAll(ph);
      return afterStop;
    });
    const r = await result(p);
    assert.deepStrictEqual(r0, { pos: 3, spoken: 1 });
    assert.strictEqual(r.spoken.length, 1, 'only one correction');
    assert.strictEqual(r.st[3], 'fixed');
    assert.strictEqual(r.mistakes, 1, 'the mistake still counts after it was fixed');
    assert.strictEqual(r.pos, r.n);
    assert.ok(r.starts <= 2, 'one restart after the spoken correction, not one per phrase: ' + r.starts);
    await p.close();
  });

  test(`${flavour}: going back over earlier words never moves progress back or re-judges them`, async () => {
    const p = await open(flavour, { unit: 'range', surah: 2, from: 2, to: 5 });
    await p.evaluate(async () => {
      const ph = phrasesOf(0, __app.passage.length);
      await reciteAll(ph.slice(0, 3));
      window.__mid = __app.pos;
      const again = [...ph[1]]; again[1] = 'شك';            // repeats an earlier phrase, with a slip, then carries on
      await reciteAll([again, ...ph.slice(3)]);
    });
    const r = await result(p);
    assert.strictEqual(r.spoken.length, 0, 'no stop on a word already passed');
    assert.strictEqual(r.pos, r.n);
    await p.close();
  });

  test(`${flavour}: sitting quietly does not keep beeping — it pauses after a while`, async () => {
    const p = await open(flavour, { unit: 'range', surah: 112, from: 1, to: 4 });
    await p.evaluate(() => new Promise(r => setTimeout(r, 12000)));
    const r = await result(p);
    const note = await p.evaluate(() => document.getElementById('note').textContent);
    assert.ok(r.starts <= 4, 'restarts while quiet: ' + r.starts);
    assert.strictEqual(r.listening, false);
    assert.match(note, /quiet/i);
    await p.close();
  });
}

test('android: a long messy session (mistakes, restarted ayat) — progress and mistakes are never lost', async () => {
  const p = await open('android', { unit: 'range', surah: 2, from: 255, to: 260 });
  const r = await p.evaluate(async () => {
    const trace = []; const iv = setInterval(() => trace.push([__app.pos, +document.querySelector('#stats').textContent.match(/Mistakes (\d+)/)[1]]), 50);
    const ph = phrasesOf(0, __app.passage.length);
    let made = 0;
    for (let i = 0; i < ph.length; i++) {
      if (i % 4 === 2 && ph[i].length > 4) {                    // a slip in every 4th phrase…
        const bad = [...ph[i]]; bad[2] = 'السماوات'; if (bad[2] === ph[i][2]) bad[2] = 'الكتاب';
        const before = __spoken.length;
        await reciteAll([bad]);
        if (__spoken.length > before) made++;
        await reciteAll([ph[i - 1].slice(-2).concat(ph[i])]);  // …then go back a little and recite it right
      } else await reciteAll([ph[i]]);
    }
    clearInterval(iv);
    return { trace, made, spoken: __spoken.length, pos: __app.pos, n: __app.passage.length, starts: __sim.starts,
      fixed: __app.W.filter(w => w.st === 'fixed').length, wrong: __app.W.filter(w => w.st === 'wr' || w.st === 'ms').length };
  });
  for (let i = 1; i < r.trace.length; i++) {
    assert.ok(r.trace[i][0] >= r.trace[i - 1][0], `progress went back: ${r.trace[i - 1][0]} → ${r.trace[i][0]}`);
    assert.ok(r.trace[i][1] >= r.trace[i - 1][1], `a mistake disappeared: ${r.trace[i - 1][1]} → ${r.trace[i][1]}`);
  }
  assert.ok(r.made >= 3, 'mistakes were caught: ' + r.made);
  assert.strictEqual(r.spoken, r.made, 'each mistake corrected once, no false stops');
  assert.strictEqual(r.fixed, r.made);
  assert.strictEqual(r.wrong, 0);
  assert.strictEqual(r.pos, r.n);
  assert.ok(r.starts <= 1 + r.made, `mic starts ${r.starts} for ${r.made} corrections`);
  await p.close();
});

// ---------- inside the Android app: native.js turns Android's recogniser and voice into the browser APIs ----------
const NATIVE = () => {
  const ev = e => setTimeout(() => window.__tasmiNative && window.__tasmiNative.onEvent(e), 0);
  const n = window.__native = { starts: 0, stops: 0, spoken: [], on: false };
  window.TasmiNative = {
    startListening() { n.starts++; n.on = true; },
    stopListening() { n.stops++; n.on = false; },
    speak(text, rate, id) { n.spoken.push(text); setTimeout(() => ev({ type: 'ttsDone', id }), 50); return true; },
    stopSpeaking() {}, hasArabicVoice() { return true; }, copy() { return true; }, ttsReady() { return true; },
    // the Quran model: n.model() is what it hears in the last seconds (unset = no model on this phone)
    setLive(on) { n.live = on; if (on) n.liveEver = true; },
    setServer(url, token) { n.server = [url, token]; }, testServer() { n.tested = (n.tested || 0) + 1; },
    canVerify() { return !!n.model; }, modelState() { return n.model ? 'ready' : 'missing'; },
    verify(id) { n.asked = (n.asked || 0) + 1; if (n.model) setTimeout(() => ev({ type: 'verified', id, text: n.model(), ms: 300 }), n.modelDelay || 300); return !!n.model; },
  };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  /** Android: partial results word by word, a final at each pause; the app's Listener restarts by itself in between */
  window.nativeRecite = async phrases => {
    for (const ph of phrases) {
      for (let i = 0; i < 100 && !n.on; i++) await wait(20);
      for (let i = 1; i <= ph.length; i++) { if (n.on) ev({ type: 'partial', text: ph.slice(0, i).join(' ') }); await wait(40); }
      if (n.on) ev({ type: 'final', text: ph.join(' ') });
      await wait(200);
    }
    await wait(300);
  };
  window.nativeEvent = ev;
};
async function openNative(set) {
  const page = await browser.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e))); page.errs = errs;
  await page.addInitScript(() => { try { if (!sessionStorage.__cleared) { localStorage.clear(); sessionStorage.__cleared = 1; } } catch (e) {} });
  await page.addInitScript(NATIVE);
  await page.goto(base + '/site/index.html?test=1&quiet=8000');
  await page.waitForFunction(() => window.__app && window.__app.passage.length > 0);
  await page.evaluate(async set => {
    for (const [k, v] of Object.entries(set)) document.getElementById(k).value = v;
    document.getElementById('unit').dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 400));
    window.phrasesOf = (a, b) => { const out = []; let cur = [], ai = null;
      for (let i = a; i < b; i++) { const [x, k] = __app.passage[i]; if (ai !== null && (x !== ai || cur.length >= 6)) { out.push(cur); cur = []; } ai = x; cur.push(...[].concat(__app.S[x].i[k])); }
      if (cur.length) out.push(cur); return out; };
  }, set);
  await page.click('#mainBtn');
  return page;
}

test('Android app: a page with a mistake — listening starts once, the word is said by Android, mistake kept', async () => {
  const p = await openNative({ unit: 'range', surah: 2, from: 2, to: 5 });
  const r = await p.evaluate(async () => {
    delete window.__spoken;                                   // use the real say() path through native.js
    const ph = phrasesOf(0, __app.passage.length), bad = ph.map(x => [...x]); bad[0][3] = 'شك';
    await nativeRecite([bad[0]]);
    await new Promise(r => setTimeout(r, 1200));
    await nativeRecite(ph);
    return { starts: __native.starts, spoken: __native.spoken, pos: __app.pos, n: __app.passage.length, st3: __app.W[3].st,
      native: document.documentElement.classList.contains('native') };
  });
  assert.deepStrictEqual(p.errs, []);
  assert.strictEqual(r.native, true);
  assert.strictEqual(r.spoken.length, 1);
  assert.match(r.spoken[0].replace(/[ً-ْ]/g, ''), /ريب/);
  assert.strictEqual(r.st3, 'fixed');
  assert.strictEqual(r.pos, r.n);
  assert.strictEqual(r.starts, 2, 'started once, and once more after saying the word');
  await p.close();
});

test('Android app: Android ends the session after a long quiet → the page pauses with a message', async () => {
  const p = await openNative({ unit: 'range', surah: 112, from: 1, to: 4 });
  const r = await p.evaluate(async () => {
    await new Promise(r => setTimeout(r, 9000));
    nativeEvent({ type: 'error', error: 'no-speech' });
    await new Promise(r => setTimeout(r, 300));
    return { listening: __app.listening, note: document.getElementById('note').textContent, starts: __native.starts };
  });
  assert.strictEqual(r.listening, false);
  assert.match(r.note, /quiet/);
  assert.strictEqual(r.starts, 1);
  await p.close();
});

test('Android app: microphone permission refused → message, no retry loop', async () => {
  const p = await openNative({ unit: 'range', surah: 112, from: 1, to: 4 });
  const r = await p.evaluate(async () => {
    nativeEvent({ type: 'error', error: 'not-allowed' });
    await new Promise(r => setTimeout(r, 500));
    return { listening: __app.listening, note: document.getElementById('note').textContent, starts: __native.starts };
  });
  assert.deepStrictEqual([r.listening, r.starts], [false, 1]);
  assert.match(r.note, /microphone/i);
  await p.close();
});

test('Android app: a long session (260 phrases) — every phrase is still judged', async () => {
  const p = await openNative({ unit: 'juz', para: 1 });
  const r = await p.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const words = []; for (let i = 0; i < __app.passage.length; i++) { const [x, k] = __app.passage[i]; words.push([].concat(__app.S[x].i[k])); }
    let i = 0, n = 0;
    while (n < 260 && i < words.length - 3) { nativeEvent({ type: 'final', text: words.slice(i, i + 3).flat().join(' ') }); i += 3; n++; await wait(15); }
    await wait(300);
    return { pos: __app.pos, expected: i, spoken: __native.spoken.length };
  });
  assert.deepStrictEqual(r, { pos: r.expected, expected: r.expected, spoken: 0 });
  await p.close();
});

test('android: the recogniser stops at every breath and is slow to restart — a first word lost in the gap is not a "skip"', async () => {
  const p = await open('android', { unit: 'range', surah: 2, from: 2, to: 5 }, { silence: 500, ready: 150 });
  const r = await p.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const ayat = []; let cur = [], ai = null;
    for (let i = 0; i < __app.passage.length; i++) { const [x, k] = __app.passage[i]; if (ai !== null && x !== ai) { ayat.push(cur); cur = []; } ai = x; cur.push(...[].concat(__app.S[x].i[k])); }
    ayat.push(cur);
    await wait(500);                                  // a person starts a moment after tapping Start
    for (const a of ayat) {
      for (const w of a) { __word(w); await wait(200); }   // fast recitation: ~5 words a second
      await wait(350); __endpoint();                  // the phrase ends…
      await wait(560);                                // …a short breath: the session ends and restarts while the next ayah begins
    }
    await wait(300);
    return { lost: __sim.heardWhileOff, spoken: __spoken.length, pos: __app.pos, n: __app.passage.length, log: (window.__log || []).map(e => e.note).filter(Boolean), dbg: (window.__log || []).map(e => e.result + ' | ' + e.heard).join('\n') };
  });
  assert.ok(r.lost >= 1, 'the simulation really lost words in the gap: ' + r.lost);
  assert.strictEqual(r.spoken, 0, 'no false "skipped" stop\n' + r.dbg);
  assert.strictEqual(r.pos, r.n);
  assert.ok(r.log.length >= 1);
  await p.close();
});

test('desktop: skipping the same word again right after its correction is still a skip', async () => {
  const p = await open('desktop', { unit: 'range', surah: 2, from: 2, to: 5 });
  const r = await p.evaluate(async () => {
    const ph = phrasesOf(0, __app.passage.length);
    const skip = [...ph[0]]; skip.splice(3, 1);             // ذلك الكتاب لا … فيه: ريب skipped
    await reciteAll([skip]);
    const first = __spoken.length;
    await reciteAll([ph[0].slice(4)]);                     // straight after the correction, skips ريب again
    return { first, second: __spoken.length, pos: __app.pos };
  });
  assert.deepStrictEqual(r, { first: 1, second: 2, pos: 3 });
  await p.close();
});

// Hamza's phone (Android 15, app in stream mode) sent the whole of al-Fatiha as ONE phrase, final only at the end.
test('Android app, one phrase for a whole page: progress moves while reciting, each check stays small, a mistake is caught', async () => {
  for (const withMistake of [false, true]) {
    const p = await openNative({ unit: 'page', page: 3 });
    const r = await p.evaluate(async withMistake => {
      delete window.__spoken;
      let maxWords = 0; const orig = Recite.assess;
      Recite.assess = (...a) => { maxWords = Math.max(maxWords, Recite.prep(a[3]).length); return orig(...a); };
      const words = []; for (let i = 0; i < __app.passage.length; i++) { const [x, k] = __app.passage[i]; words.push([].concat(__app.S[x].i[k])); }
      const bad = 60;                                       // a wrong word in the middle of the page
      const said = words.map((w, i) => withMistake && i === bad ? ['السماوات'] : w).flat();
      let mid = -1;
      for (let i = 1; i <= said.length; i++) {
        if (!__native.on) break;                            // stopped for the mistake
        nativeEvent({ type: 'partial', text: said.slice(0, i).join(' ') });
        await new Promise(r => setTimeout(r, 25));
        if (i === Math.floor(said.length / 2)) mid = __app.pos;
      }
      await new Promise(r => setTimeout(r, 1200));
      if (!withMistake) nativeEvent({ type: 'final', text: said.join(' ') });   // the phrase ends with the page
      await new Promise(r => setTimeout(r, 300));
      return { maxWords, mid, pos: __app.pos, n: __app.passage.length, spoken: __native.spoken.length, stop: __app.stop && __app.stop.i, bad, total: said.length };
    }, withMistake);
    assert.deepStrictEqual(p.errs, []);
    assert.ok(r.mid > 20, 'progress moved while reciting: ' + r.mid);
    assert.ok(r.maxWords < 45, `each check looked at ${r.maxWords} words (of ${r.total})`);
    if (withMistake) assert.deepStrictEqual([r.spoken, r.stop], [1, r.bad]);
    else assert.deepStrictEqual([r.spoken, r.pos], [0, r.n]);
    await p.close();
  }
});

// ---------- the Quran model's second opinion ----------
test('Android app + Quran model: Google mishears a word the reciter said right → the model saves it, no stop', async () => {
  const p = await openNative({ unit: 'range', surah: 2, from: 2, to: 5 });
  const r = await p.evaluate(async () => {
    delete window.__spoken;
    const ph = phrasesOf(0, __app.passage.length), google = ph.map(x => [...x]); google[0][3] = 'شك';   // Google: لا شك
    __native.model = () => ph[0].join(' ');                       // the Quran model heard: لا ريب
    await nativeRecite(google);
    await new Promise(r => setTimeout(r, 600));
    return { spoken: __native.spoken.length, asked: __native.asked, pos: __app.pos, n: __app.passage.length, st3: __app.W[3].st,
      log: __log.map(e => e.result + (e.note ? ' / ' + e.note : '')).join(' | ') };
  });
  assert.deepStrictEqual(p.errs, []);
  assert.strictEqual(r.spoken, 0, 'not stopped: ' + r.log);
  assert.strictEqual(r.asked, 1);
  assert.strictEqual(r.st3, 'ok');
  assert.strictEqual(r.pos, r.n);
  assert.match(r.log, /heard it said right/);
  await p.close();
});
test('Android app + Quran model: a real mistake — the model hears it too → stop on it', async () => {
  const p = await openNative({ unit: 'range', surah: 2, from: 2, to: 5 });
  const r = await p.evaluate(async () => {
    delete window.__spoken;
    const ph = phrasesOf(0, __app.passage.length), said = ph.map(x => [...x]); said[0][3] = 'شك';
    __native.model = () => said[0].join(' ');                     // the reciter really said شك
    await nativeRecite([said[0]]);
    await new Promise(r => setTimeout(r, 800));
    return { spoken: __native.spoken.length, stop: __app.stop && __app.stop.i, st3: __app.W[3].st };
  });
  assert.deepStrictEqual(r, { spoken: 1, stop: 3, st3: 'wr' });
  await p.close();
});
test('Android app + Quran model: the model too slow, or not on the phone → the stop goes ahead', async () => {
  for (const setup of ['slow', 'none']) {
    const p = await openNative({ unit: 'range', surah: 2, from: 2, to: 5 });
    const r = await p.evaluate(async setup => {
      delete window.__spoken;
      const ph = phrasesOf(0, __app.passage.length), google = ph.map(x => [...x]); google[0][3] = 'شك';
      if (setup === 'slow') { __native.model = () => ph[0].join(' '); __native.modelDelay = 6000; }
      await nativeRecite([google[0]]);
      await new Promise(r => setTimeout(r, setup === 'slow' ? 3500 : 300));
      return { spoken: __native.spoken.length, stop: __app.stop && __app.stop.i };
    }, setup);
    assert.deepStrictEqual(r, { spoken: 1, stop: 3 }, setup);
    await p.close();
  }
});

// ---------- the Quran model as the main listener (windows of the last seconds, every 1.5 s) ----------
const WINDOWS = async (p, { said, wrongAt, wrongWord }) => p.evaluate(async ({ said, wrongAt, wrongWord }) => {
  delete window.__spoken;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const words = []; for (let i = 0; i < __app.passage.length; i++) { const [x, k] = __app.passage[i]; words.push([].concat(__app.S[x].i[k])); }
  const heard = words.map((w, i) => i === wrongAt ? [wrongWord] : w);   // what the Quran model hears
  const n = said || words.length;
  for (let i = 3; i <= n + 3 && !__native.spoken.length; i += 3) {             // the reciter says ~3 words per 1.5 s
    const upto = Math.min(i, n), from = Math.max(0, upto - 14);
    nativeEvent({ type: 'window', text: heard.slice(from, upto).flat().join(' '), ms: 400, full: from > 0 });
    await wait(60);
  }
  await wait(300);
  return { spoken: __native.spoken.length, pos: __app.pos, n: __app.passage.length, stop: __app.stop && __app.stop.i, live: __native.liveEver, liveAtEnd: __native.live,
    st: __app.W.map(w => w.st), log: (window.__log || []).map(e => e.result).join(' | '), card: document.getElementById('scWhy').textContent };
}, { said, wrongAt, wrongWord });

test('Quran model listens: follows a whole page from its windows, no stops', async () => {
  const p = await openNative({ unit: 'page', page: 3 });
  const r = await WINDOWS(p, {});
  assert.deepStrictEqual(p.errs, []);
  assert.strictEqual(r.live, true, 'the app was asked for windows');
  assert.strictEqual(r.liveAtEnd, false, 'and told to rest at the end of the page');
  assert.strictEqual(r.spoken, 0, r.log);
  assert.strictEqual(r.pos, r.n);
  assert.ok(r.st.every(x => x === 'ok'));
  await p.close();
});
test('Quran model listens: a real wrong word → stop on it, showing what was heard', async () => {
  const p = await openNative({ unit: 'page', page: 3 });
  const r = await WINDOWS(p, { wrongAt: 40, wrongWord: 'السماوات' });
  assert.deepStrictEqual([r.spoken, r.stop, r.st[40]], [1, 40, 'wr'], r.log);
  assert.match(r.card, /السماوات/);
  await p.close();
});
test("Quran model listens: the model hears a wrong word; Google writes the real ayah — Google can't overrule it, stop", async () => {
  // Hamza's test mistakes were all overruled by Google this way: it knows the Quran and writes the ayah as it should be
  const p = await openNative({ unit: 'page', page: 3 });
  const r = await p.evaluate(async () => {
    delete window.__spoken;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const words = []; for (let i = 0; i < __app.passage.length; i++) { const [x, k] = __app.passage[i]; words.push([].concat(__app.S[x].i[k])); }
    const heard = words.map((w, i) => i === 40 ? ['السماوات'] : w);
    for (let i = 3; i <= words.length + 3 && !__native.spoken.length; i += 3) {
      const upto = Math.min(i, words.length), from = Math.max(0, upto - 14);
      nativeEvent({ type: 'partial', text: words.slice(Math.max(0, upto - 10), upto).flat().join(' ') });   // Google: the real ayah
      await wait(20);
      nativeEvent({ type: 'window', text: heard.slice(from, upto).flat().join(' '), ms: 400, full: from > 0 });
      await wait(60);
    }
    await wait(300);
    return { spoken: __native.spoken.length, stop: __app.stop && __app.stop.i };
  });
  assert.deepStrictEqual(r, { spoken: 1, stop: 40 });
  await p.close();
});

test('Quran model listens: switched off → windows ignored, Google follows as before', async () => {
  const p = await openNative({ unit: 'range', surah: 112, from: 1, to: 4 });
  const r = await p.evaluate(async () => {
    document.getElementById('quranOn').click();
    nativeEvent({ type: 'window', text: 'قل هو الله أحد الله الصمد', ms: 300, full: false });
    await new Promise(r => setTimeout(r, 100));
    const afterWindow = __app.pos;
    await nativeRecite([phrasesOf(0, 4).flat()]);
    return { afterWindow, pos: __app.pos, live: __native.live };
  });
  assert.deepStrictEqual(r, { afterWindow: 0, pos: 4, live: false });
  await p.close();
});

test('Quran model listens: the real model output for al-Mulk 1–12 (Husary, phone-like audio) → followed to the end, no stop', async () => {
  const windows = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'fixtures/mulk-1-12.quran-model-windows.json'), 'utf8'));
  const p = await openNative({ unit: 'range', surah: 67, from: 1, to: 12 });
  const r = await p.evaluate(async windows => {
    delete window.__spoken;
    for (const w of windows) { nativeEvent({ type: 'window', text: w.text, ms: 300, full: w.t > 8 }); await new Promise(r => setTimeout(r, 15)); }
    await new Promise(r => setTimeout(r, 300));
    return { spoken: __native.spoken.length, pos: __app.pos, n: __app.passage.length, log: (window.__log || []).map(e => e.result).join(' | ') };
  }, windows);
  assert.strictEqual(r.spoken, 0, r.log);
  assert.strictEqual(r.pos, r.n);
  await p.close();
});

test("Quran model listens: Hamza's own phone (Android 15) — al-Fatiha, real model windows + Google → to the end, no stop", async () => {
  // what the Quran model heard every 1.5 s on Hamza's phone (from his Copy log), with its mis-splits (أن رحمن for
  // الرحمن, أنا عمد for أنعمت), a word lost at a window edge, ض heard as ج/د, and Whisper's طسم/يس in the silence
  const windows = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'fixtures/fatiha-hamza-phone.quran-model-windows.json'), 'utf8'));
  const p = await openNative({ unit: 'range', surah: 1, from: 1, to: 7 });
  const r = await p.evaluate(async windows => {
    delete window.__spoken;
    const words = phrasesOf(0, __app.passage.length).flat();
    for (const [x, text] of windows.entries()) {
      // Google, meanwhile, heard the words up to about where the window ends
      // (Google streams words live, a little ahead of the model's 8 s windows every 1.5 s)
      const said = Math.min(words.length, Math.round((x + 1) * words.length / windows.length) + 4);
      nativeEvent({ type: 'partial', text: words.slice(0, said).join(' ') });   // on his phone Google sent the whole surah as one phrase
      await new Promise(r => setTimeout(r, 10));
      nativeEvent({ type: 'window', text, ms: 1100, full: x >= 5 }); await new Promise(r => setTimeout(r, 15));
    }
    await new Promise(r => setTimeout(r, 300));
    return { spoken: __native.spoken.length, pos: __app.pos, n: __app.passage.length, log: (window.__log || []).map(e => e.result).join(' | ') };
  }, windows);
  assert.strictEqual(r.spoken, 0, r.log);
  assert.strictEqual(r.pos, r.n, r.log);
  await p.close();
});

test('the right word is spoken as plain Arabic: no Quran-only marks for the phone\'s voice to spell out by name', async () => {
  const p = await openNative({ unit: 'range', surah: 2, from: 62, to: 62 });
  const r = await p.evaluate(() => ['مُّصَدِّقٗا', 'وَٱلصَّٰبِـِٔينَ', 'ٱلرَّحۡمَٰنِ', 'عَلَىٰ', '۞إِنَّ', 'ٱلضَّآلِّينَ'].map(w => window.__speakable(w)));
  for (const w of r) assert.match(w, /^[ء-يً-ْ ]+$/, w);
  assert.deepStrictEqual(r.slice(2, 4), ['الرَّحْمَانِ', 'عَلَى']);
  await p.close();
});

test('Makharij: the model hears والصابئين said as والسابعين → a makharij stop Google can\'t overrule; switched off → no stop', async () => {
  for (const on of [true, false]) {
    const p = await openNative({ unit: 'range', surah: 2, from: 62, to: 62 });
    const r = await p.evaluate(async on => {
      delete window.__spoken;
      if (!on) document.getElementById('makharijOn').click();
      const words = phrasesOf(0, __app.passage.length).flat(), at = words.findIndex(w => w.includes('الصابئين'));
      const heard = words.map((w, i) => i === at ? 'والسابعين' : w);
      for (let i = 2; i <= words.length + 3 && !__native.spoken.length; i += 2) {
        const upto = Math.min(i, words.length);
        nativeEvent({ type: 'partial', text: words.slice(0, upto + 2).join(' ') });       // Google: the dictionary word
        await new Promise(r => setTimeout(r, 15));
        nativeEvent({ type: 'window', text: heard.slice(Math.max(0, upto - 10), upto).join(' '), ms: 900, full: upto > 10 });
        await new Promise(r => setTimeout(r, 50));
      }
      await new Promise(r => setTimeout(r, 300));
      return { at, spoken: __native.spoken.length, stop: __app.stop && __app.stop.i, title: document.getElementById('scTitle').textContent,
        why: document.getElementById('scWhy').textContent, pos: __app.pos, n: __app.passage.length };
    }, on);
    if (on) {
      assert.deepStrictEqual([r.spoken, r.stop], [1, r.at]);
      assert.match(r.title, /Makharij/);
      assert.match(r.why, /والسابعين/);
    } else assert.deepStrictEqual([r.spoken, r.pos], [0, r.n]);
    await p.close();
  }
});

test('Quran model listens: skipping a whole ayah (9 words) → stop on the first skipped word', async () => {
  const p = await openNative({ unit: 'range', surah: 1, from: 1, to: 7 });
  const r = await p.evaluate(async () => {
    delete window.__spoken;
    const words = phrasesOf(0, __app.passage.length).flat();
    const said = [...words.slice(0, 8), ...words.slice(17)];          // ...رب العالمين اهدنا الصراط... (الرحمن … نستعين left out)
    for (let i = 2; i <= said.length + 3 && !__native.spoken.length; i += 2) {
      const upto = Math.min(i, said.length);
      nativeEvent({ type: 'window', text: said.slice(Math.max(0, upto - 9), upto).join(' '), ms: 900, full: upto > 9 });
      await new Promise(r => setTimeout(r, 50));
    }
    await new Promise(r => setTimeout(r, 300));
    return { spoken: __native.spoken.length, stop: __app.stop && __app.stop.i, title: document.getElementById('scTitle').textContent };
  });
  assert.deepStrictEqual([r.spoken, r.stop], [1, 8]);
  assert.match(r.title, /skipped/);
  await p.close();
});
test("Quran model listens: Hamza's fast (hadr) al-Fatiha — the model can't follow → Google judges instead, and catches his skip", async () => {
  const windows = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'fixtures/fatiha-hamza-hadr.quran-model-windows.json'), 'utf8'));
  const p = await openNative({ unit: 'range', surah: 1, from: 1, to: 7 });
  const r = await p.evaluate(async windows => {
    delete window.__spoken;
    const words = phrasesOf(0, __app.passage.length).flat();
    const google = [...words.slice(0, 8), ...words.slice(17)];        // Google heard the skip (الرحمن … نستعين left out)
    for (const [x, text] of windows.entries()) {
      if (__native.spoken.length) break;
      nativeEvent({ type: 'partial', text: google.slice(0, Math.min(google.length, Math.round((x + 1) * google.length / windows.length))).join(' ') });
      await new Promise(r => setTimeout(r, 40));
      nativeEvent({ type: 'window', text, ms: 1400, full: x >= 6 }); await new Promise(r => setTimeout(r, 40));
    }
    if (!__native.spoken.length) { nativeEvent({ type: 'final', text: google.join(' ') }); await new Promise(r => setTimeout(r, 300)); }
    return { spoken: __native.spoken.length, stop: __app.stop && __app.stop.i, log: (window.__log || []).map(e => e.result).join(' | ') };
  }, windows);
  assert.match(r.log, /can't follow/);
  assert.deepStrictEqual([r.spoken, r.stop], [1, 8], r.log);
  await p.close();
});

test('in sync: nothing is marked or highlighted ahead of what the Quran model heard, even when Google is ahead', async () => {
  const p = await openNative({ unit: 'range', surah: 1, from: 1, to: 7 });
  const r = await p.evaluate(async () => {
    delete window.__spoken;
    const words = phrasesOf(0, __app.passage.length).flat();
    nativeEvent({ type: 'partial', text: words.join(' ') });                 // Google already has the whole surah
    for (let upto = 2; upto <= 12; upto += 2) {                              // the model has heard only the first 12 words
      nativeEvent({ type: 'window', text: words.slice(Math.max(0, upto - 8), upto).join(' '), ms: 900, full: upto > 8 });
      await new Promise(r => setTimeout(r, 60));
    }
    await new Promise(r => setTimeout(r, 200));
    const spans = [...document.querySelectorAll('#mushaf .w')];
    return { pos: __app.pos, ahead: spans.slice(12).filter(s => /\b(ok|live)\b/.test(s.className)).length, heard: document.getElementById('heard').textContent };
  });
  assert.ok(r.pos <= 12, 'pos ' + r.pos);
  assert.strictEqual(r.ahead, 0, 'words after the 12th lit up');
  await p.close();
});

test('Mac server: address and token reach the app; its windows are followed; the log says which ears; unreachable → noted', async () => {
  const p = await openNative({ unit: 'range', surah: 112, from: 1, to: 4 });
  const r = await p.evaluate(async () => {
    const u = document.getElementById('serverUrl'), t = document.getElementById('serverToken');
    u.value = 'http://192.168.1.20:8765'; u.dispatchEvent(new Event('change'));
    t.value = 'ab12cd34'; t.dispatchEvent(new Event('change'));
    document.getElementById('serverTest').click();
    nativeEvent({ type: 'server', test: true, ok: true, model: 'naazimsnh02/whisper-large-v3-turbo-ar-quran', device: 'mps', ms: 40 });
    const words = phrasesOf(0, __app.passage.length).flat();
    for (let i = 2; i <= words.length + 2; i += 2) {
      nativeEvent({ type: 'window', text: words.slice(0, Math.min(i, words.length)).join(' '), ms: 420, serverMs: 310, via: 'server', model: 'naazimsnh02/whisper-large-v3-turbo-ar-quran', full: false });
      await new Promise(r => setTimeout(r, 40));
    }
    nativeEvent({ type: 'server', ok: false, error: 'no answer from http://192.168.1.20:8765' });
    await new Promise(r => setTimeout(r, 200));
    return { server: __native.server, tested: __native.tested, pos: __app.pos, n: __app.passage.length, state: document.getElementById('serverState').textContent,
      saved: localStorage.getItem('tasmi.serverUrl'), log: (window.__log || []).map(e => e.result).join(' | ') };
  });
  assert.deepStrictEqual(r.server, ['http://192.168.1.20:8765', 'ab12cd34']);
  assert.strictEqual(r.tested, 1);
  assert.strictEqual(r.pos, r.n);
  assert.match(r.log, /listening with the Mac server: naazimsnh02/);
  assert.match(r.log, /not answering/);
  assert.match(r.saved, /192\.168\.1\.20/);
  await p.close();
});
