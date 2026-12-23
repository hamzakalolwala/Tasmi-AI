/* Tasmi AI: listens with the browser's speech recognition, matches every word against the passage, stops on a
 * wrong or skipped word and says the right one, then keeps listening on its own. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const TEST = params.has('test');
  const VER = window.TASMI_V || '';
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- state ----------
  let SURAHS = [], DIV = null, LINES = null, START = [], S = [], passage = [], T = [], W = [], spans = [];
  let pos = 0, mode = 'mic', listening = false, selfPtr = 0, hints = new Set(), stop = null, unitLabel = '';
  let heardFinal = '', interim = '', live = null, muted = false;
  const ears_ = () => (window.TasmiNative && TasmiNative.setLive ? TasmiNative : window.TasmiMac) || null;
  const log = [];
  // (the text writes the open tanweens with other marks — ٗ ٞ ٖ — that the font lacks or draws as something else)
  const TANWEEN = { '\u0657': '\u08F0', '\u065E': '\u08F1', '\u0656': '\u08F2' };
  const disp = (ai, k) => S[ai].d[k].replace(/[\u0656\u0657\u065E]/g, c => TANWEEN[c]);
  const wordName = i => passage[i] ? disp(passage[i][0], passage[i][1]) : '';
  const ayahRef = (sn, an) => `${sn}:${an}`;
  const refOf = i => ayahRef(S[passage[i][0]].sn, S[passage[i][0]].an);

  // ---------- what to recite: safha, ruba, nisf, para, one ayah, or an ayah range (Madani 604-page mushaf) ----------
  const idOf = (sn, an) => START[sn] + an - 1;
  function sa(id) { let s = 1; while (s < 114 && START[s + 1] <= id) s++; return [s, id - START[s] + 1]; }
  function showSel() {
    const u = $('unit').value;
    document.querySelectorAll('#sel [data-u]').forEach(l => { l.style.display = l.dataset.u.split(' ').includes(u) ? '' : 'none'; });
  }
  function clampInputs() {
    const cl = (el, lo, hi) => { el.value = Math.max(lo, Math.min(hi, Math.round(+el.value || lo))); return +el.value; };
    cl($('page'), 1, 604); cl($('para'), 1, 30);
    const n = SURAHS[+$('surah').value - 1][3];
    cl($('ayah'), 1, n); const f = cl($('from'), 1, n); $('to').value = Math.max(f, Math.min(n, +$('to').value || n));
    return $('unit').value;
  }
  function chosen() {
    const u = clampInputs(), j = +$('para').value, sn = +$('surah').value;
    if (u === 'page') return { r: DIV.page[+$('page').value - 1], label: 'Safha ' + $('page').value };
    if (u === 'juz') return { r: DIV.juz[j - 1], label: 'Para ' + j };
    if (u === 'ruba') { const q = (j - 1) * 8 + (+$('ruba').value - 1) * 2; return { r: [DIV.rub[q][0], DIV.rub[q + 1][1]], label: `Para ${j}, ruba ${$('ruba').value}` }; }
    if (u === 'nisf') { const q = (j - 1) * 8 + (+$('nisf').value - 1) * 4; return { r: [DIV.rub[q][0], DIV.rub[q + 3][1]], label: `Para ${j}, nisf ${$('nisf').value}` }; }
    if (u === 'ayah') { const id = idOf(sn, +$('ayah').value); return { r: [id, id], label: '' }; }
    return { r: [idOf(sn, +$('from').value), idOf(sn, +$('to').value)], label: '' };
  }
  function step(d) {
    const u = $('unit').value;
    if (u === 'page') $('page').value = +$('page').value + d;
    else if (u === 'juz') $('para').value = +$('para').value + d;
    else if (u === 'ruba' || u === 'nisf') {
      const el = $(u), n = u === 'ruba' ? 4 : 2; let k = +el.value + d, j = +$('para').value;
      if (k > n) { k = 1; j++; } if (k < 1) { k = n; j--; }
      if (j >= 1 && j <= 30) { el.value = k; $('para').value = j; }
    } else {
      const cur = chosen().r, len = cur[1] - cur[0] + 1, id = d > 0 ? cur[1] + 1 : cur[0] - len;
      if (id < 1 || id > 6236) return;
      const [s2, a2] = sa(id); $('surah').value = s2;
      if (u === 'ayah') $('ayah').value = a2;
      else { $('from').value = a2; $('to').value = Math.min(SURAHS[s2 - 1][3], a2 + len - 1); }
    }
    build();
  }
  const surahCache = {};
  /** fetch JSON, retrying twice (a flaky phone connection) */
  async function getJSON(url) {
    let err;
    for (let t = 0; t < 3; t++) {
      try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
      catch (e) { err = e; await new Promise(r => setTimeout(r, 400 * (t + 1))); }
    }
    throw err;
  }
  async function loadSurah(n) {
    if (!surahCache[n]) surahCache[n] = getJSON(`words/${n}.json?v=${VER}`).then(d => d.map((a, i) => ({ ...a, sn: n, an: i + 1 })));
    try { return await surahCache[n]; } catch (e) { delete surahCache[n]; throw e; }
  }
  // the expected sounds of each ayah (site/phon/N.json), for the Quran sounds model — loaded when its windows come
  const phonCache = {};
  function loadPhon(n) {
    if (!phonCache[n]) phonCache[n] = getJSON(`phon/${n}.json?v=${VER}`).catch(e => { delete phonCache[n]; throw e; });
    return phonCache[n];
  }
  async function build() {
    showSel();
    const { r: [f, l], label } = chosen();
    const [s0, a0] = sa(f), [s1, a1] = sa(l);
    const newLabel = (label ? label + ' · ' : '') + `${SURAHS[s0 - 1][2]} ${ayahRef(s0, a0)}` + (f !== l ? ` – ${s1 !== s0 ? SURAHS[s1 - 1][2] + ' ' : ''}${ayahRef(s1, a1)}` : '');
    lsSet('tasmi.sel', { unit: $('unit').value, page: $('page').value, para: $('para').value, ruba: $('ruba').value, nisf: $('nisf').value,
      surah: $('surah').value, ayah: $('ayah').value, from: $('from').value, to: $('to').value });
    const token = (build.token = (build.token || 0) + 1);
    const ayat = [];
    try {
      for (let sn = s0; sn <= s1; sn++) {
        const data = await loadSurah(sn);
        for (let an = sn === s0 ? a0 : 1; an <= (sn === s1 ? a1 : data.length); an++) ayat.push(data[an - 1]);
      }
    } catch (e) {
      if (token === build.token) note(`Could not load ${esc(SURAHS[s0 - 1][2])} — check your internet connection and choose it again.`, true);
      return;
    }
    if (token !== build.token) return;
    unitLabel = newLabel;
    // (the name in bold; the ayat never broken in the middle of a number)
    $('unitDesc').innerHTML = unitLabel.split(' · ').map((x, i) => i ? ' <span class="dot">·</span> ' + x.split(' – ').map(esc).map(y => `<span>${y}</span>`).join(' – ') : `<b>${esc(x)}</b>`).join('');
    if ($('note').dataset.err && !listening) note('');
    if (listening || wantListen) stopListening();
    S = ayat; passage = [];
    S.forEach((a, ai) => a.d.forEach((_, k) => passage.push([ai, k])));
    T = Recite.tokens(S, passage);
    layout();
    reset(); setMain();
  }
  /** the passage's words on the page, in the printed mushaf's lines ("Mushaf lines") or running on */
  function layout() {
    const box = $('mushaf'); box.innerHTML = ''; spans = [];
    const frag = document.createDocumentFragment(), byLine = !!LINES && $('linesOn').checked;
    box.classList.toggle('lines', byLine);
    let into = frag, lineId = 0;
    passage.forEach(([ai, k], i) => {
      const a = S[ai];
      if (k === 0 && a.an === 1) { const h = document.createElement('span'); h.className = 'sh'; h.textContent = 'سورة ' + SURAHS[a.sn - 1][1]; frag.appendChild(h); lineId = 0; }
      if (byLine) {
        const id = lineOf(a, k);
        if (id !== lineId) {
          if (lineId && id >> 4 !== lineId >> 4) { const e = document.createElement('div'); e.className = 'pg'; e.textContent = (id >> 4).toLocaleString('ar-EG'); frag.appendChild(e); }
          into = document.createElement('div'); into.className = 'ln'; into.dataset.line = id; frag.appendChild(into); lineId = id;
        }
      }
      const sp = document.createElement('span'); sp.className = 'w p'; sp.textContent = disp(ai, k); sp.dataset.i = i;
      spans.push(sp); into.appendChild(sp); into.appendChild(document.createTextNode(' '));
      if (k === a.d.length - 1) {
        const am = document.createElement('span'); am.className = 'am'; am.textContent = a.an.toLocaleString('ar-EG');
        into.appendChild(am); into.appendChild(document.createTextNode(' '));
      }
    });
    box.appendChild(frag); fitLines();
  }
  function relayout() { layout(); render(); }
  /** page × 16 + line of a word in the printed Madani mushaf (site/lines.json) */
  function lineOf(a, k) { const r = LINES[a.sn - 1][a.an - 1]; let j = 0; while (j < r.length - 2 && k >= r[j + 1]) { k -= r[j + 1]; j += 2; } return r[j]; }
  /** mushaf lines: one text size at which the lines fit the width (a few long ones a little smaller), the words spread
   *  over the line; a line the passage starts or ends inside keeps its words at that end */
  function fitLines() {
    const box = $('mushaf'), L = [...box.querySelectorAll('.ln')];
    if (!L.length) return;
    box.style.setProperty('--fs', '20px'); L.forEach(l => { l.style.fontSize = ''; l.style.maxWidth = ''; l.className = 'ln fit'; });
    let width = L[0].parentNode.clientWidth - parseFloat(getComputedStyle(box).paddingLeft) * 2;
    if (width <= 0) return;
    const w = L.map(l => l.getBoundingClientRect().width / 20);       // each line's width per px of text size
    const sorted = [...w].sort((a, b) => a - b), usual = sorted[Math.floor(0.9 * (sorted.length - 1))];
    const fs = Math.min(34, width / usual);
    if (fs === 34) { width = Math.ceil(usual * fs); L.forEach(l => { l.style.maxWidth = width + 'px'; }); }   // a wide screen: the page keeps its shape, centred
    box.style.setProperty('--fs', fs.toFixed(2) + 'px');
    // does the passage start inside a printed line (the ayah before ends on it)?
    const a0 = S[0], inside = a0.an > 1 && LINES[a0.sn - 1][a0.an - 2].slice(-2)[0] === lineOf(a0, 0);
    L.forEach((l, x) => {
      const short = w[x] * fs < width * 0.72, first2 = l.dataset.line >> 4 <= 2;   // (pages 1 and 2 are centred in the mushaf)
      l.className = 'ln' + (first2 ? ' mid' : !short ? '' : x === 0 && inside ? ' tail' : x === L.length - 1 ? ' head' : ' mid');
      if (w[x] * fs > width) l.style.fontSize = (width / w[x]).toFixed(2) + 'px';
    });
  }
  function reset() {
    W = passage.map(() => ({ st: 'p', everWrong: false, heard: '' }));
    hkSeen = 0; tailTill = 0; hkGap = null; trail.length = 0; $('hkNote').className = '';
    pos = 0; selfPtr = 0; hints = new Set(); heardFinal = ''; interim = ''; dropN = 0; live = null; hideStop();
    if (typeof verdicts !== 'undefined') { verdicts.clear(); if (verifying) clearTimeout(verifying.timer); verifying = null; qt = null; googleDone = googleNow = ''; weak = false; quality.length = 0; }
    render();
  }

  // ---------- the listener: the browser's speech recognition, restarted after every phrase ----------
  /** The microphone stays on for the whole recitation: one continuous recogniser session, restarted only when Chrome
   *  ends it (a long silence, a network hiccup) — every start beeps on Android, so never restart per phrase. */
  function makeListener() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    let want = false, rec = null, epoch = 0, fails = 0, timer = 0, dog = 0, quietSince = 0, first = true;
    const h = { f: [], p: [], s: [] }, emit = (k, e) => h[k].forEach(fn => fn(e));
    const FATAL = { 'not-allowed': 'not_granted', 'service-not-allowed': 'not_granted', 'language-not-supported': 'unavailable' };
    const BACKOFF = [0, 200, 600, 1200, 2500, 4000];   // ms before restarting after 0, 1, 2… failed sessions in a row
    const clean = t => String(t || '').replace(/\s+/g, ' ').trim();
    const reasonOf = err => err === 'audio-capture' ? 'audio' : err === 'network' ? 'network' : 'error';
    function giveUp(reason) { want = false; epoch++; clearTimeout(timer); clearTimeout(dog); if (rec) { try { rec.abort(); } catch (e) {} rec = null; } emit('s', { state: 'idle', reason }); }
    function open() {
      const my = ++epoch;
      // (re)opening the microphone: words said just now may not be recorded. In the Android app the native side
      // reports real gaps itself (none while it records the mic itself)
      if (!window.TasmiNative) gapAt = Date.now();
      first = false;
      let gotResult = false, err = null, lastPar = '';
      const done = [];            // result indexes already passed on as final
      let said = '';              // everything passed on as final in this session (Android repeats it in later results)
      rec = new SR(); rec.lang = 'ar-SA'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
      // a recogniser stuck in the middle of a phrase (no new result for a long time) is replaced; plain silence is fine
      const pet = () => { clearTimeout(dog); dog = setTimeout(() => { if (my === epoch && rec && lastPar) { try { rec.abort(); } catch (e) {} finish(); } }, 12000); };
      /** drop what was already passed on: Android writes earlier finals again at the start of later results */
      const fresh = t => {
        if (said && t.startsWith(said)) return t.slice(said.length).trim();
        if (said && said.endsWith(t)) return '';
        return t;
      };
      rec.onresult = e => {
        if (my !== epoch) return;          // a phrase from before a stop: ignore
        pet(); gotResult = true; quietSince = Date.now();
        if (fails >= 2) emit('s', { state: 'listening' }); fails = 0;   // recovered: clear the note
        const par = [];
        for (let i = 0; i < e.results.length; i++) {
          const r = e.results[i], t = clean(r[0] && r[0].transcript);
          if (r.isFinal) {
            if (done[i]) continue;
            done[i] = true;
            const n = fresh(t);
            if (n) { said = clean(said + ' ' + n); lastPar = ''; emit('f', n); }
          } else if (t) par.push(t);
        }
        // Android may also send growing copies of the same words as separate interim results: keep only the longest
        const kept = par.filter((x, i) => !par.slice(i + 1).some(y => y.startsWith(x)));
        lastPar = fresh(clean(kept.join(' ')));
        emit('p', lastPar);
      };
      rec.onerror = e => { if (my === epoch) err = e.error; };
      let ended = false;
      function finish() {
        if (ended || my !== epoch) return; ended = true;
        clearTimeout(dog); rec = null;
        // words heard but never finalised (Chrome ended mid-phrase): judge them as final
        if (lastPar) { emit('f', lastPar); lastPar = ''; }
        if (!want) return emit('s', { state: 'idle', reason: 'stopped' });
        if (FATAL[err]) return giveUp(FATAL[err]);
        // nobody has said anything for a while: stop instead of restarting (and beeping) again and again
        if (Date.now() - quietSince > QUIET) return giveUp('quiet');
        // a session with nothing heard because of a real problem counts as a failure; silence (no-speech) does not
        if (!gotResult && err && err !== 'no-speech' && err !== 'aborted') fails++;
        else if (!gotResult && !err) fails = Math.min(fails + 0.5, 3);   // ended at once with nothing: slow down a little
        if (fails >= 8) return giveUp(reasonOf(err));
        if (fails >= 2 && err) emit('s', { state: 'retrying', reason: reasonOf(err) });
        clearTimeout(timer);
        timer = setTimeout(() => { if (want && !rec) { try { open(); } catch (x) { giveUp('error'); } } }, BACKOFF[Math.min(Math.floor(fails), BACKOFF.length - 1)]);
      }
      rec.onend = finish;
      rec.start();
    }
    return {
      start() {
        if (want) return;
        want = true; fails = 0; quietSince = Date.now(); first = true;
        try { open(); } catch (e) { giveUp('error'); return false; }
        emit('s', { state: 'listening' }); return true;
      },
      stop() { const was = want || rec; want = false; epoch++; clearTimeout(timer); clearTimeout(dog); if (rec) { try { rec.abort(); } catch (e) {} rec = null; } if (was) emit('s', { state: 'idle', reason: 'stopped' }); },
      get on() { return want; },
      get gapAt() { return Math.max(gapAt, window.__tasmiGapAt || 0); },
      onFinal(fn) { h.f.push(fn); }, onPartial(fn) { h.p.push(fn); }, onState(fn) { h.s.push(fn); },
    };
  }
  const QUIET = TEST && params.has('quiet') ? +params.get('quiet') : 40000;   // ms of silence before listening pauses
  let gapAt = 0, phraseAt = 0, phrasePos = -1;   // when and where (in the passage) the current phrase began
  window.__tasmiMode = (m, why) => {
    let model = ''; try { model = window.TasmiNative && TasmiNative.modelState ? `; Quran model: ${TasmiNative.modelState()}` : ''; } catch (e) {}
    addLog({ heard: '', result: `listening mode: ${m} (${why})${model}` });
  };
  let L = null, wantListen = false, sayToken = 0, wake = null, hiddenWhileListening = false;
  const NOTES = {
    not_granted: 'Chrome blocked the microphone. Tap the lock icon next to the address, allow Microphone, then tap <b>Continue</b>.',
    unavailable: 'Arabic speech recognition is not available in this browser. Use Chrome, or Self-check.',
    network: 'Speech recognition needs internet. Check your connection and tap <b>Continue</b>.',
    audio: 'The microphone is not available — another app (or a call) may be using it. Close it and tap <b>Continue</b>.',
    error: 'Listening stopped unexpectedly. Tap <b>Continue</b> to carry on.',
    ...(window.TasmiNative ? {         // inside the Android app
      not_granted: 'Tasmi AI needs the microphone. Tap <b>Continue</b> and allow it — or allow Microphone in Android Settings → Apps → Tasmi AI → Permissions.',
      unavailable: 'Arabic speech recognition is not installed on this phone. Install or update the <b>Google</b> app (and "Speech Recognition & Synthesis"), then tap <b>Continue</b>.',
    } : {}),
    quiet: 'Listening paused because it was quiet for a while. Tap <b>Continue</b> when you are ready.',
  };
  const RETRY = { network: 'No connection to speech recognition. Trying again…', audio: 'The microphone is busy (another app or a call?). Trying again…', error: 'Listening hiccup. Trying again…' };
  window.__tasmiRefused = () => { if (!wantListen) note(NOTES.not_granted, true); };
  async function keepAwake(on) {
    try {
      if (on && !wake && navigator.wakeLock && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
      else if (!on && wake) { const w = wake; wake = null; await w.release(); }
    } catch (e) { /* no wake lock (battery saver, old browser): the screen may sleep */ }
  }
  function startListening() {
    if (!L) {
      L = makeListener();
      if (!L) { note('This browser has no speech recognition. Open the page in <b>Google Chrome</b>, or use <b>Self-check</b>.'); return; }
      L.onPartial(t => { if (!muted) { if (t && !interim && !heardFinal.trim()) { phraseAt = Date.now(); phrasePos = pos; } interim = t; if (t) thinkSoon(); else render(); } });
      L.onFinal(t => { if (!muted) { if (!interim && !heardFinal.trim()) { phraseAt = Date.now(); phrasePos = pos; } heardFinal += ' ' + t; interim = ''; think(true); } });
      L.onState(({ state, reason }) => {
        if (muted) return;
        if (state === 'retrying') note(RETRY[reason] || RETRY.error, true);
        else if (state === 'listening') { if ($('note').dataset.err) note(''); }
        else if (state === 'idle' && reason !== 'stopped') {
          // listening gave up by itself
          wantListen = false; listening = false; keepAwake(false);
          if (NOTES[reason]) note(NOTES[reason], true);
        }
        setMain(); status();
      });
    }
    note(''); heardFinal = ''; interim = ''; dropN = 0; forgetVerdicts(pos);
    wantListen = true;
    googleDone = googleNow = ''; if (qt) qt.forget(pos);
    if (L.start() === false) { wantListen = false; note(NOTES.error, true); }
    else { listening = true; keepAwake(true); }
    setLive();
    setMain(); render(); status();
  }
  function stopListening() {
    forgetVerdicts(pos);
    lastWindowAt = 0; try { if (ears_()) ears_().setLive(false); } catch (e) {}
    wantListen = false; listening = false; sayToken++; muted = false; pending = null; clearTimeout(pendingT);
    if (L) L.stop(); keepAwake(false);
    live = null; interim = ''; setMain(); render(); status();
  }
  // screen off / tab hidden: Chrome stops the microphone; carry on by itself when the page is back
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (wantListen && mode === 'mic') { hiddenWhileListening = true; forgetVerdicts(pos); sayToken++; muted = false; interim = ''; pending = null; clearTimeout(pendingT); if (L) L.stop(); listening = false; wake = null; }
    } else if (hiddenWhileListening) {
      hiddenWhileListening = false;
      if (mode === 'mic' && !$('sumDlg').open) startListening();
    }
  });

  // ---------- each time words come in: where are we, and is anything wrong? ----------
  let thinkQ = 0, pending = null, pendingT = 0, dropN = 0;
  const HOLD = TEST && params.has('hold') ? +params.get('hold') : 800;   // ms an interim mistake must hold before stopping
  function thinkSoon() { if (thinkQ) return; thinkQ = requestAnimationFrame(() => { thinkQ = 0; if (interim) think(false); }); }
  function think(final) {
    if (final && thinkQ) { cancelAnimationFrame(thinkQ); thinkQ = 0; }
    if (quranLive()) {
      googleNow = (heardFinal + ' ' + interim).trim();
      if (final) { googleDone = (googleDone + ' ' + heardFinal).trim().split(/\s+/).slice(-40).join(' '); heardFinal = ''; googleNow = ''; }
      return render();
    }
    const said = (heardFinal + ' ' + interim).trim();
    if (!said) return;
    // basmala / isti'adha before the words are not part of the passage — except in al-Fatiha, where the basmala is ayah 1
    let fatiha = false;
    for (let i = Math.max(0, pos - 8); i <= Math.min(pos, passage.length - 1); i++) { const x = S[passage[i][0]]; if (x.sn === 1 && x.an <= 2) fatiha = true; }
    const text = fatiha ? said : Recite.withoutPreamble(said);
    if (!fatiha && (!text || Recite.isPreamble(said))) {
      if (final) { addLog({ heard: said, result: 'basmala / isti\'adha — ignored' }); heardFinal = ''; live = null; dropN = 0; render(); }
      return;
    }
    // words already confirmed while this phrase was still going on are not looked at again (a long phrase — Android
    // may send a whole page as one — would otherwise get slower to check with every word)
    const all = Recite.prep(text);
    if (dropN > all.length) dropN = 0;
    const res = Recite.assess(T, passage, pos, all.slice(dropN).join(' '));
    // a phrase that began just after a microphone restart may have lost its first word: not a skip
    // (only at the very start of the phrase — not after words of it were confirmed — and never for the word just
    // corrected: skipping it again is a real skip)
    const g = L ? L.gapAt : 0, softStart = !!(g && phraseAt && phraseAt >= g && phraseAt - g < 2500) && pos === phrasePos
      && !(W[pos] && W[pos].everWrong);
    const vetoed = new Set([...verdicts].filter(([wi, v]) => v === 'said' && wi >= pos).map(([wi]) => wi));
    const d = Recite.decide(res, passage, T, final, { softStart, vetoed });
    live = res && res.frontier >= res.a ? res : null;
    if (d.stop != null) {
      // Chrome rewrites its interim guesses: stop on an interim result only once the same mistake has held for a moment
      if (final) { pending = null; return stopOrVerify(res, d, text, true); }
      const key = d.stop + '|' + d.kind + '|' + d.heard, now = Date.now();
      if (!pending || pending.key !== key) { pending = { key, since: now }; clearTimeout(pendingT); pendingT = setTimeout(() => { if (pending && pending.key === key && interim && !muted) think(false); }, HOLD + 30); }
      else if (now - pending.since >= HOLD) { pending = null; return stopOrVerify(res, d, text, false); }
    } else if (!final) {
      pending = null;
      // confirm the words that are clearly done: right, with 4 more right words after them
      if (res && res.frontier - pos >= 4) {
        let c = pos; while (c < res.frontier - 3 && res.status[c] === 'ok') c++;
        if (c - pos >= 2 && res.hOf[c - 1] != null) {
          for (let i = pos; i < c; i++) mark(i, 'ok');
          pos = c;
          dropN += Math.max(0, res.hOf[c - 1] + 1 - 3);   // keep the last 3 heard words: the recogniser may still rewrite them
        }
      }
    }
    if (final) pending = null;
    if (final && verifying) { verifying.final = true; render(); return; }   // keep the phrase until the model answers
    if (final) {
      const entry = { heard: text, at: res ? `${res.a + 1}–${res.frontier + 1}` : '' };
      if (d.commit != null) {
        for (let i = pos; i < d.commit; i++) mark(i, 'ok');   // only new words: earlier ones keep what they were
        if (d.soft != null) entry.note = `${wordName(d.soft)} not heard just after a mic restart — not counted as skipped`;
        for (const wi of [...verdicts.keys()]) if (wi < d.commit) { if (verdicts.get(wi) === 'said') entry.note = (entry.note ? entry.note + '; ' : '') + `${wordName(wi)}: Quran model heard it right (Google misheard)`; verdicts.delete(wi); }
        pos = Math.max(pos, d.commit); entry.result = 'ok → ' + (pos < passage.length ? wordName(pos) : 'end');
        hideStop();
        if (pos >= passage.length) toastNote('MashaAllah, you reached the end. Tap <b>Finish</b> for your result, or <b>Next</b> for the next part.');
      } else { entry.result = 'did not match the passage'; if (pos > 0) toastNote(`That didn't match. Carry on from <b>${esc(wordName(pos))}</b>.`); }
      addLog(entry);
      heardFinal = ''; live = null; dropN = 0;
    }
    render();
  }
  function mark(i, st, heard) {
    const w = W[i];
    if (st === 'ok') W[i] = { ...w, st: w.everWrong ? 'fixed' : 'ok' };
    else W[i] = { st, everWrong: true, heard: heard || w.heard };
  }

  // ---------- the Quran model's second opinion (Android app) ----------
  // Before stopping, the app asks the Quran model on the phone what it heard in the last seconds. If it heard the
  // word said right, Google misheard: no stop. If it heard something else, or can't tell, the stop goes ahead.
  const verdicts = new Map();          // word index → 'said' | 'not' | 'unknown' (until the reciter is past it)
  let verifying = null, verifySeq = 0;
  const canVerify = () => { try { return !!(window.TasmiNative && TasmiNative.canVerify && TasmiNative.canVerify()); } catch (e) { return false; } };
  function stopOrVerify(res, d, text, final) {
    const v = verdicts.get(d.stop);
    if (v === 'said') return render();                       // (decide already skips it; just in case)
    if (v || !canVerify()) return correct(res, d, text);
    if (verifying) { verifying.final = verifying.final || final; return; }   // already asking about this phrase
    const id = 'v' + (++verifySeq);
    verifying = { id, wi: d.stop, kind: d.kind, heard: d.heard, final, at: Date.now() };
    let asked = false;
    try { asked = TasmiNative.verify(id, 10000); } catch (e) { asked = false; }
    if (!asked) { verifying = null; return correct(res, d, text); }
    verifying.timer = setTimeout(() => answer({ id, text: '', error: 'too slow' }), VERIFY_MS);
  }
  function answer(ev) {
    const v = verifying;
    if (!v || ev.id !== v.id) return;
    clearTimeout(v.timer); verifying = null;
    const c = ev.error ? { said: 'unknown' } : Recite.confirm(T, v.wi, ev.text);
    verdicts.set(v.wi, c.said);
    addLog({ heard: ev.text || '', result: `Quran model on ${wordName(v.wi)}: ${c.said === 'said' ? 'heard it said right — not stopped' : c.said === 'not' ? 'did not hear it — stop' : "can't tell — stop"}`
      + ` (${ev.ms != null ? ev.ms + ' ms' : ''}${ev.error ? ', ' + ev.error : ''}; Google heard ${v.kind === 'ms' ? 'nothing' : v.heard || '?'})` });
    if (muted || !wantListen) return;
    // judge again with the answer: a word the model heard is fine, anything else stops now (no more waiting)
    const final = v.final && !!heardFinal.trim();
    if (heardFinal.trim() || interim) think(final);
    if (c.said !== 'said' && !stop && !verifying && W[v.wi] && W[v.wi].st === 'p' && pos <= v.wi) {
      // the phrase moved on meanwhile and the mistake isn't in what is heard now: stop on it anyway
      correct({ a: pos, frontier: v.wi }, { stop: v.wi, kind: v.kind, heard: v.heard }, '');
    }
  }
  window.__tasmiVerified = answer;
  const VERIFY_MS = TEST && params.has('verifyms') ? +params.get('verifyms') : 3000;

  // ---------- the Quran model as the main listener (Android app) ----------
  // Every 1.5 s the app's Quran model says what it heard in the last 8 s; Recite.tracker follows the reciter from those
  // overlapping windows. Before a stop, Google is asked as a second ear: if Google heard that word right, no stop.
  // While windows come in, Google's own judging is off (its words only feed that second ear).
  let PU = null, PUfor = null, PUloading = null;
  /** the sounds model's script as plain Arabic (for the "heard" line and the mistake card) */
  const prettyPh = p => String(p || '').replace(/ۥ+/g, 'و').replace(/ۦ+/g, 'ي').replace(/ں+/g, 'ن').replace(/۾+/g, 'م').replace(/ٲ/g, 'ء').replace(/[ڇ۪ۜـؙ]/g, '').replace(/ا{2,}/g, 'ا');
  let qt = null, lastWindowAt = 0, googleDone = '', googleNow = '', stuck = 0, weak = false, modelHeard = '';
  const quality = [], fronts = [];     // how much of each recent window matched the passage; how far they reached
  const winLog = [];
  // the Quran model's ears: the Android app (phone or Mac server), or — page opened from server/tasmi_server.py on a
  // computer — that computer itself (mac.js)
  const quranWanted = () => !!(ears_() && $('quranOn').checked);
  const quranLive = () => Date.now() - lastWindowAt < 4500;
  function setLive() { try { if (ears_()) ears_().setLive(quranWanted() && wantListen); } catch (e) {} }
  function window_(ev) {
    winLog.push({ t: new Date().toLocaleTimeString(), pos, text: ev.text, ph: ev.ph, ms: ev.ms, full: ev.full, error: ev.error, via: ev.via || 'phone', serverMs: ev.serverMs }); if (winLog.length > 120) winLog.shift();
    const ears = ev.via === 'server' ? 'mac' : 'phone';
    if (ears !== earsWere) { earsWere = ears; addLog({ heard: '', result: ears === 'mac' ? `listening with the Mac server: ${ev.model} (${ev.serverMs} ms on the Mac, ${ev.ms} ms round trip${serverFails ? `; back after ${serverFails} failed tr${serverFails > 1 ? 'ies' : 'y'}` : ''})` : `listening with the phone's own model${$('serverUrl').value.trim() ? '' : ' (no Mac server set — Settings → Mac server: the Mac hears much better)'}` }); }
    if (ears === 'mac') serverFails = 0;
    if (muted || !wantListen || mode !== 'mic' || !quranWanted() || ev.error || (pos >= passage.length && Date.now() > tailTill)) return;
    // the sounds model (server/phonemes.py) writes sounds, checked against the passage's expected sounds
    const sounds = typeof ev.ph === 'string';
    if (sounds && PUfor !== passage) {
      const want = passage, sns = [...new Set(S.map(a => a.sn))];
      if (PUloading !== want) {
        PUloading = want;
        Promise.all(sns.map(loadPhon)).then(ds => {
          if (passage !== want) return;
          const by = {}; sns.forEach((sn, k) => { by[sn] = ds[k]; });
          PU = Recite.phUnits(S, passage, (sn, an) => by[sn][an - 1]); PUfor = want; qt = null;
        }).catch(() => { PUloading = null; });
      }
      return;
    }
    if (qt && qt.sounds !== sounds) qt = null;
    if (!qt) { qt = Recite.tracker(T, passage.length, { makharij: $('makharijOn').checked, ph: sounds ? PU : null, hukm: sounds && ahkamOn() }); qt.sounds = sounds; }
    // basmala / isti'adha before the passage are not part of it (in al-Fatiha the basmala is ayah 1)
    let fatiha = false;
    for (let i = Math.max(0, pos - 8); i <= Math.min(pos, passage.length - 1); i++) { const x = S[passage[i][0]]; if (x.sn === 1 && x.an <= 2) fatiha = true; }
    ev.text = Recite.unloop(ev.text);
    const text = fatiha ? ev.text : Recite.withoutPreamble(ev.text);
    const before = pos;
    const r = qt.feed(pos, sounds ? ev.ph : Recite.prep(text), !!ev.full || cutByGap(ev), performance.now() / 1000, sounds && $('gopOn').checked ? ev.lp : null);
    if (sounds && r.stop && r.stop.heard) r.stop.heard = prettyPh(r.stop.heard);
    if (before >= passage.length) { ahkam(r.hukm); return render(); }   // (past the end: only the last word's ahkam were still to come)
    // the model can't follow this recitation (too fast — hadr — or too noisy): most of what it hears isn't in the
    // passage here. Then Google judges, as without the model, until the model matches again.
    if (sounds ? ev.ph.length >= 12 : Recite.prep(text).length >= 3) { quality.push(r.quality || 0); if (quality.length > 5) quality.shift(); }
    const avg = quality.length >= 3 ? quality.reduce((a, b) => a + b, 0) / quality.length : 1;
    // (not for the sounds model: it follows any speed, and a low match there is talk between ayat — Google judging
    // then stopped on words said right)
    if (!weak && !sounds && avg < 0.4) { weak = true; addLog({ heard: ev.text, result: `Quran model can't follow here (matched ${Math.round(avg * 100)}%) — Google listens` }); }
    else if (weak && avg >= 0.55) { weak = false; qt.forget(pos); addLog({ heard: ev.text, result: `Quran model follows again (matched ${Math.round(avg * 100)}%)` }); }
    if (weak) { lastWindowAt = 0; return render(); }
    if (!quranLive()) { googleDone = (googleDone + ' ' + heardFinal + ' ' + interim).trim().split(/\s+/).slice(-40).join(' '); heardFinal = ''; interim = ''; googleNow = ''; }
    lastWindowAt = Date.now();
    if (r.pos < before) return render();
    for (let i = pos; i < r.pos; i++) mark(i, 'ok');
    let moved = r.pos > pos;
    if (moved && !r.stop) hkGap = null;                     // (moved up to a missing word: a word half heard before the stop)
    pos = r.pos;
    const on = afterGap(r);
    if (on > pos) {
      addLog({ heard: '', result: `${on - pos === 1 ? wordName(pos) : `words ${pos + 1}–${on}`} not heard — the microphone was off while the word before was being corrected; not counted as skipped` });
      for (; pos < on; pos++) { qt.accept(pos); mark(pos, 'ok'); }
      moved = true; r.stop = null; hkGap = null;
    }
    trail.push([Date.now(), pos]); while (trail.length && Date.now() - trail[0][0] > 12000) trail.shift();
    // stuck on a word the model keeps mishearing (or merging with the next one) for 2 windows: if Google heard it
    // said right, take Google's word for it and move on
    stuck = moved || r.stop ? 0 : stuck + 1;
    // (only the one word it is stuck on, and only once the model has heard the reciter go on past it — the page never
    // runs ahead of what the model heard)
    // (the passage's last word has nothing after it: there, the model having heard up to the word before it in its
    // last few windows is enough)
    fronts.push(r.frontier); if (fronts.length > 3) fronts.shift();
    const last = pos === passage.length - 1, pastIt = r.frontier > pos || (last && Math.max(...fronts) >= pos - 1);
    // (sounds: a window every 0.3 s — the last word gets 1.5 s to be judged by the model first; and never a word it hears wrong)
    const heardWrong = sounds && r.status && /^(mk|wr)$/.test(r.status[pos] || '');
    if ((last ? stuck >= (sounds ? 5 : 1) : stuck >= 2) && pastIt && !heardWrong) {
      const google = (googleDone + ' ' + googleNow).trim();
      // (never for a word any window heard wrong: Google would just write the real ayah over the reciter's mistake)
      for (let n = 0; n < 2 && pos < passage.length && (pos < r.frontier || pos === passage.length - 1) && qt.votes(pos).bad === 0 && Recite.confirm(T, pos, google).said === 'said'; n++) {
        qt.accept(pos); mark(pos, 'ok');
        addLog({ heard: ev.text, note: 'Google heard: ' + google.split(/\s+/).slice(-12).join(' '), result: `✓ ${wordName(pos)} counted right — the Quran model heard it unclearly, Google heard it right` });
        pos++; stuck = 0;
      }
    }
    // "being heard": only the words this window matched, going on from pos without a gap
    let f = pos - 1; while (f + 1 < passage.length && f + 1 <= r.frontier && r.status && r.status[f + 1] === 'ok') f++;
    live = f >= pos ? { a: pos, frontier: f } : null;
    modelHeard = sounds ? prettyPh(ev.ph) : ev.text;
    // (the end may come from a window or from the Google rescue above)
    const done = before < passage.length && pos >= passage.length;
    if (done) {                                             // done: the model can rest — once the last word's madd is measured
      const rest = () => { tailTill = 0; try { if (pos >= passage.length) ears_().setLive(false); } catch (e) {} };
      if (sounds && ahkamOn() && ev.lp) { tailTill = Date.now() + 2500; setTimeout(rest, 2500); } else rest();
    }
    if (moved || done) { hideStop(); if (done) toastNote('MashaAllah, you reached the end. Tap <b>Finish</b> for your result, or <b>Next</b> for the next part.'); }
    ahkam(r.hukm, !!r.stop);                                // (after hideStop above: its own card stays)
    if (r.stop) return quranStop(r.stop, ev.text);
    render();
  }
  window.__tasmiWindow = window_;
  // ---------- ahkam (tajweed), as Hamza's book teaches them, held against Husain bs's reading (recite.js: hukmOf, HUSAIN) ----------
  let tailTill = 0, hkSeen = 0, hkT = 0;
  // A stop on ahkam keeps his place, so he may recite on while the word is being said — with the microphone off: those
  // words are never heard, and were called "skipped". hkGap: as many words from there on as he can have said meanwhile
  // (at his own speed) are not a skip; it ends with the first new word heard.
  let hkGap = null; const trail = [];
  function gapEnds() {                                      // the microphone is on again
    if (!hkGap || hkGap.t1) return;
    hkGap.t1 = Date.now();
    const a = trail[0], b = trail[trail.length - 1], dt = a ? (b[0] - a[0]) / 1000 : 0;
    const perSec = dt > 3 ? Math.min(3.5, Math.max(1, (b[1] - a[1]) / dt)) : 1.5;
    // (the last second before the stop was heard too late to count)
    hkGap.n = Math.min(8, Math.ceil(perSec * ((hkGap.t1 - hkGap.heard) / 1000 + 1.2)) + 1);
  }
  /** the first windows after it begin wherever he is, maybe in the middle of a word — unless he was silent first */
  function cutByGap(ev) {
    if (!hkGap || !hkGap.t1 || Date.now() - hkGap.t1 > 7000) return false;
    const g = ev.lp ? Recite.phLp(ev.lp) : null;
    return !(g && g.at.length && g.at[0] > 8);
  }
  /** where he is when he is heard again after it: the first of two words heard right, or one long one heard twice — all
   *  at once, or the page stays behind him (each of the words not heard used to wait for its own windows: up to 8 s) */
  function afterGap(r) {
    if (!hkGap || !hkGap.t1 || !r.status) return -1;
    const end = Math.min(passage.length, hkGap.pos + hkGap.n), said = i => /^(ok|wr|mk)$/.test(r.status[i] || '');
    let f = pos; while (f <= end && !said(f)) f++;
    if (f > end || f === pos) return -1;
    let right = 0; for (let i = f; i <= r.frontier; i++) if (r.status[i] === 'ok') right++;
    const u = PU && PU.find(x => f >= x.wi && f < x.wi + x.n), twice = hkGap.at === f && right >= 1 && !!u && u.forms[0].length / u.n >= 5;
    hkGap.at = right ? f : -1;
    return right >= 2 || twice || (r.stop && r.stop.kind === 'ms' && r.stop.wi === pos) ? f : -1;
  }
  const ahkamOn = () => $('ahkamOn').checked && $('gopOn').checked;
  // what to call them, and what is asked for
  const HUKM = {
    mut: ['Madd', 'before a hamza in the same word it is stretched'], laz: ['Madd', 'before a tashdeed or sukoon it is stretched the longest'],
    mun: ['Madd', 'Husain bs reads this one short'],
    ghu: ['Ghunna', 'hold the مّ / نّ in the nose'], idg: ['Joining with ghunna', 'the ن goes into the next letter, held in the nose'],
    ikh: ['Hidden ن', 'hold it in the nose, not a clear ن'], iql: ['Small meem', 'the ن becomes م before ب, held'], sha: ['م before ب', 'hold it in the nose'],
    idl: ['Joining without ghunna', 'the ن is not said: straight into the next letter'], wqf: ['Stopping', 'stop on sukoon, without the last haraka'],
  };
  const secs = x => x.toFixed(1) + ' s';
  function hukmSay(h) {
    const [name, ask] = HUKM[h.kind];
    if (h.kind === 'wqf') return { name, what: 'the last haraka was said before the stop', ask };
    if (h.said) return { name, what: 'the ن was said clearly', ask };
    if (h.kind === 'mun') return { name: name + ' too long', what: `yours ${secs(h.sec)}, Husain bs about ${secs(h.his)}`, ask };
    return { name: name + ' too short', what: `yours ${secs(h.sec)}, Husain bs about ${secs(h.his)} at your speed`, ask };
  }
  /** what the tracker settled about ahkam: a word that needs care is marked (it stays a right word: never a mistake).
   *  quiet: a word is about to be corrected — only mark */
  function ahkam(list, quiet) {
    let bad = null;
    for (const h of list || []) {
      const w = W[h.wi]; if (!w) continue;
      const old = (w.hk || []).find(x => x.id === h.id);
      if (old) { if (h.ok && !old.ok) { old.fixed = true; old.sec = h.sec; } continue; }
      hkSeen++; W[h.wi] = { ...w, hk: [...(w.hk || []), h] };
      if (h.ok) continue;
      bad = bad || h;
      const s = hukmSay(h); addLog({ heard: '', result: `ahkam: ${wordName(h.wi)} — ${s.name} (${s.what})` });
    }
    if (!bad || quiet) return;
    if ($('ahkamStop').checked && !stop) return hukmStop(bad);
    const s = hukmSay(bad), n = $('hkNote');
    n.innerHTML = `<bdi>${esc(wordName(bad.wi))}</bdi> <b>${esc(s.name)}</b> — ${esc(s.what)}`; n.dataset.i = bad.wi; n.className = 'show';
    clearTimeout(hkT); hkT = setTimeout(() => { n.className = ''; }, 7000);
  }
  /** "Stop me on ahkam": the card and Husain's voice, but his place is kept — he may say it again or just go on */
  function hukmStop(h) {
    const s = hukmSay(h);
    hkGap = { pos, heard: lastWindowAt, t1: 0, n: 0 };
    stop = { i: h.wi, kind: 'hk', heard: '' };
    $('stopCard').className = 'show hk'; document.body.classList.add('stopped');
    $('scTitle').textContent = `${s.name} · ayah ${refOf(h.wi)}`; $('scWord').textContent = wordName(h.wi);
    $('scWhy').textContent = `${s.what[0].toUpperCase() + s.what.slice(1)} — ${s.ask}.`; $('scRight').style.display = '';
    render(); say(h.wi, false, true);
  }
  // ---------- the Mac server (server/tasmi_server.py): a bigger model on a computer, the phone's own as fallback ----------
  let earsWere = '', serverFails = 0;
  function setServer() {
    try { if (window.TasmiNative && TasmiNative.setServer) TasmiNative.setServer($('serverUrl').value.trim(), $('serverToken').value.trim()); } catch (e) {}
  }
  window.__tasmiServer = ev => {
    if (ev.test) {
      $('serverState').textContent = ev.ok ? `— ✓ ${ev.model.split('/').pop()} on ${ev.device} (${ev.ms} ms)` : '— ✗';
      return toastNote(ev.ok ? `Mac server works: <b>${esc(ev.model)}</b> on ${esc(ev.device)}, answered in ${ev.ms} ms.` : esc(ev.error || 'No answer') + '. Check the address, that the server is running, and that the phone is on the same Wi-Fi.');
    }
    if (!ev.ok) serverFails++;
    if (!ev.ok && window.TasmiMac && !window.TasmiNative) {
      if (earsWere !== 'none') { earsWere = 'none'; addLog({ heard: '', result: `Quran model on this computer not answering (${ev.error}) — Google listens meanwhile` }); }
      return;
    }
    if (!ev.ok && earsWere !== 'phone') { earsWere = 'phone'; addLog({ heard: '', result: `Mac server not answering (${ev.error}) — the phone's own model for now` }); $('serverState').textContent = '— not answering'; }
  };
  function quranStop(st, modelText) {
    // Google may only say "it was there" for a word the model did not hear at all (a skip: the model may have missed a
    // quiet word). It never overrules a word the model heard wrong, or a makharij slip: Google knows the Quran and
    // writes the real ayah even when the reciter said it wrong (Hamza's test mistakes were all overruled that way).
    const google = (googleDone + ' ' + googleNow).trim(), gNote = 'Google heard: ' + google.split(/\s+/).slice(-12).join(' ');
    // A WRONG word: a real slip is heard the same way in each window (نستأون, نستءون); the model mishearing a right
    // word comes out different each time (يحبي, يحت, يحزي — Hamza's Baqarah log, all said right). So when Google heard
    // it right and the model's readings don't agree yet, check one more window before stopping; still disagreeing →
    // counted right.
    if (st.kind === 'wr' && !Recite.consistent(qt.readings(st.wi)) && Recite.confirm(T, st.wi, google).said === 'said') {
      if (qt.doubt(st.wi)) {
        addLog({ heard: modelText, note: gNote, result: `Quran model heard ${st.heard} for ${wordName(st.wi)}, Google heard it right — checking once more` });
        return render();
      }
      qt.accept(st.wi); mark(st.wi, 'ok'); pos = Math.max(pos, st.wi + 1);
      addLog({ heard: modelText, note: gNote, result: `✓ ${wordName(st.wi)} counted right — the Quran model heard it differently each time (${qt.readings(st.wi).join(' / ')}), Google heard it right` });
      return render();
    }
    const g = st.kind !== 'ms' ? { said: 'unknown' } : Recite.confirm(T, st.wi, google);
    if (g.said === 'said') {
      qt.accept(st.wi); mark(st.wi, 'ok'); pos = Math.max(pos, st.wi + 1);
      addLog({ heard: modelText, note: 'Google heard: ' + (googleDone + ' ' + googleNow).trim().split(/\s+/).slice(-12).join(' '), result: `Quran model: ${st.kind === 'ms' ? 'skipped' : 'wrong'} ${wordName(st.wi)}${st.heard ? ' (heard ' + st.heard + ')' : ''} — Google heard it right, not stopped` });
      return render();
    }
    qt.forget(st.wi);
    correct({ a: pos, frontier: st.wi }, { stop: st.wi, kind: st.kind, heard: st.heard }, modelText);
  }

  // ---------- the muhaffiz stops you and says the right word ----------
  /** forget the Quran model's answers from here on, and any question still out (a stop, a new start, a correction) */
  function forgetVerdicts(from) {
    for (const wi of [...verdicts.keys()]) if (wi >= from) verdicts.delete(wi);
    if (verifying) { clearTimeout(verifying.timer); verifying = null; }
  }
  function correct(res, d, text) {
    forgetVerdicts(d.stop); hkGap = null;
    googleDone = googleNow = ''; if (qt) qt.forget(d.stop);
    for (let i = pos; i < d.stop; i++) mark(i, 'ok');
    mark(d.stop, d.kind === 'ms' ? 'ms' : 'wr', d.heard);
    if (d.kind === 'mk') W[d.stop].mk = true;
    pos = d.stop; heardFinal = ''; interim = ''; live = null; dropN = 0;
    addLog({ heard: text, at: `${res.a + 1}–${res.frontier + 1}`, result: (d.kind === 'ms' ? 'skipped ' : d.kind === 'mk' ? 'makharij ' : 'wrong ') + wordName(d.stop) + (d.heard ? ` (heard ${d.heard})` : '') });
    stop = { i: d.stop, kind: d.kind, heard: d.heard };
    $('stopCard').className = 'show';
    document.body.classList.add('stopped');
    $('scTitle').textContent = (d.kind === 'ms' ? 'You skipped' : d.kind === 'mk' ? 'Makharij' : 'Mistake') + ' · ayah ' + refOf(d.stop);
    $('scWord').textContent = wordName(d.stop);
    $('scWhy').innerHTML = d.kind === 'ms' ? 'This word was left out.' : d.kind === 'mk' ? `Heard as: <bdi class="ar">${esc(d.heard)}</bdi> — the word is right, mind the letters` : d.heard ? `You said: <bdi class="ar">${esc(d.heard)}</bdi>` : '';
    $('scRight').style.display = d.kind === 'ms' ? 'none' : '';
    render();
    requestAnimationFrame(() => { const sp = spans[d.stop]; if (sp) window.scrollBy({ top: sp.getBoundingClientRect().top - 120, behavior: 'smooth' }); });
    say(d.stop);
  }
  function hideStop() { $('stopCard').className = ''; document.body.classList.remove('stopped'); stop = null; }
  /** the mushaf (Uthmani) spelling as plain Arabic a phone's voice reads as a word: Quran-only marks spelled out by
   *  name otherwise (مُّصَدِّقٗا → "ميم ضم صاد فتح…"). Keeps the letters and the 8 normal harakat, nothing else. */
  const speakable = t => String(t)
    .replace(/ـ/g, '')                                   // tatweel
    .replace(/ٱ/g, 'ا')                                  // alef wasla
    .replace(/ۡ/g, 'ْ')                                  // small sukun-head → sukun
    .replace(/([ىي])ٰ/g, '$1').replace(/ٰ/g, 'ا')         // superscript alef → alef (not after ى: عَلَىٰ)
    .replace(/[ٗ\u08F0]/g, 'ً').replace(/[ٞ\u08F1]/g, 'ٌ').replace(/[ٖ\u08F2]/g, 'ٍ')   // open tanween marks → tanween
    .replace(/ٔ/g, 'ء').replace(/ٕ/g, 'ء')               // hamza above / below as a mark → hamza
    .replace(/[^ء-يً-ْ ]/g, '')      // anything else (waqf signs, small waw/ya, madd…) out
    .replace(/\s+/g, ' ').trim();
  if (TEST) window.__speakable = speakable;
  let voices = [];
  const loadVoices = () => { try { voices = speechSynthesis.getVoices() || []; } catch (e) { voices = []; } };
  if (window.speechSynthesis) { loadVoices(); try { speechSynthesis.addEventListener('voiceschanged', loadVoices); } catch (e) {} }
  function arabicVoice() { if (!voices.length) loadVoices(); return voices.find(x => /^ar[-_]SA/i.test(x.lang)) || voices.find(x => /^ar/i.test(x.lang)) || null; }
  let warnedVoice = false;
  /** pause listening, say the word, listen again (only if still wanted: the reciter may have stopped meanwhile) */
  function say(i, asked, held) {                            // asked: tapped, so also with "Say the right word" off; held: ahkam
    const word = speakable(wordName(i));
    const my = ++sayToken;
    muted = true; if (L) L.stop(); listening = wantListen;
    try { if (window.TasmiMac) TasmiMac.pause(true); } catch (e) {}   // the Mac's mic would hear the spoken word
    const resume = () => {
      if (my !== sayToken) return;                    // a newer word is being said, or listening was stopped
      muted = false; try { if (window.TasmiMac) TasmiMac.pause(false); } catch (e) {}
      gapEnds();
      if (wantListen && mode === 'mic' && document.visibilityState !== 'hidden') { heardFinal = ''; interim = ''; dropN = 0; if (L.start() === false) { wantListen = false; listening = false; note(NOTES.error, true); } else listening = true; }
      else listening = false;
      setMain(); status(); render();
    };
    if (TEST && window.__spoken) { window.__spoken.push(word); setTimeout(resume, 30); return; }
    // Husain's own voice (his recordings, on the Mac): the word cut from where he recites it
    let url = null;
    try { const [ai, k] = passage[i]; if (window.TasmiMac && TasmiMac.voice) url = TasmiMac.voice(S[ai].sn, S[ai].an, k, !!held); } catch (e) {}
    if (url && (asked || $('voiceOn').checked)) {
      const a = new Audio(url); say.a = a;
      let done = false; const fin = () => { if (!done) { done = true; setTimeout(resume, 400); } };
      const fallback = () => { if (!done) { done = true; robot(); } };       // not in his recordings: the phone's voice
      a.onended = fin; a.onerror = fallback; setTimeout(fin, 7000);
      a.play().catch(fallback);
      return;
    }
    robot();
    function robot() {
    if (!(asked || $('voiceOn').checked) || !window.speechSynthesis) { setTimeout(resume, 700); return; }
    try {
      if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(word); u.lang = 'ar-SA'; const v = arabicVoice(); if (v) u.voice = v; u.rate = 0.8;
      if (!v && voices.length && !warnedVoice) { warnedVoice = true; toastNote('No Arabic voice on this device, so the word may not be spoken. Install Arabic in your phone\'s <b>Text-to-speech</b> settings.'); }
      say.u = u;                                      // keep a reference: Chrome drops onend of garbage-collected utterances
      // wait a little after the voice ends, so the recogniser does not hear the app's own voice
      let done = false; const fin = () => { if (!done) { done = true; setTimeout(resume, 400); } };
      u.onend = fin; u.onerror = fin; setTimeout(fin, 4000);
      setTimeout(() => { if (my === sayToken) speechSynthesis.speak(u); else fin(); }, 60);
    } catch (e) { resume(); }
    }
  }

  // ---------- rendering ----------
  function render() {
    let ok = 0, wrong = 0, fixed = 0;
    const reach = mode === 'self' ? selfPtr : pos;
    for (let i = 0; i < W.length; i++) {
      let st = W[i].st;
      if (mode === 'self') st = W[i].st === 'wr' ? 'wr' : i < selfPtr ? 'ok' : 'p';
      if (st === 'p' && live && i >= live.a && i <= live.frontier) st = 'live';   // being recited right now
      if (st === 'p' && hints.has(i)) st = 'hint';
      if (W[i].st === 'ok') ok++; if (W[i].everWrong) wrong++; if (W[i].st === 'fixed') fixed++;   // a fixed mistake still counts as a mistake
      const c = 'w ' + st + (i === reach && (listening || mode === 'self') ? ' cur' : '') + (hkOf(i).length && st !== 'wr' && st !== 'ms' ? ' hk' : '');
      if (spans[i] && spans[i]._c !== c) { spans[i].className = c; spans[i]._c = c; }
    }
    const cur = spans[Math.min(reach, spans.length - 1)];
    if (cur && (listening || mode === 'self')) {
      const r = cur.getBoundingClientRect();
      if (r.top > innerHeight - 280 || r.top < 60) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    const pct = W.length ? Math.round(100 * Math.min(reach, W.length) / W.length) : 0;
    const hk = W.reduce((n, _, i) => n + hkOf(i).length, 0);
    $('stats').innerHTML = `<span>Progress <b>${pct}%</b></span><span>Correct <b>${ok}</b></span><span>Mistakes <b>${wrong}</b></span><span>Fixed <b>${fixed}</b></span>${hkSeen ? `<span>Ahkam right <b>${hkSeen - hk}/${hkSeen}</b></span>` : ''}`;
    $('prog').firstElementChild.style.width = pct + '%';
    $('mushaf').classList.toggle('hide', $('hideT').checked);
    $('heard').textContent = listening && quranLive() ? modelHeard.split(/\s+/).slice(-12).join(' ')
      : listening && (heardFinal || interim) ? (heardFinal + ' ' + interim).trim().split(/\s+/).slice(-12).join(' ') : '';
  }
  /** the ahkam of word i that need care (not the ones he then said right) */
  const hkOf = i => ((W[i] && W[i].hk) || []).filter(h => !h.ok && !h.fixed);
  function setMain() {
    const b = $('mainBtn');
    b.classList.toggle('live', listening);
    if (mode === 'self') { $('mainTxt').textContent = 'Reveal next ayah'; $('hintBtn').textContent = 'Next word'; }
    else { $('mainTxt').textContent = listening ? 'Stop listening' : (W.some(w => w.st !== 'p') ? 'Continue' : 'Start tasmi'); $('hintBtn').textContent = 'Hint'; }
  }
  /** who judges right now: the Quran model, or only Google (no model on this page, switched off, or not answering) */
  let liveSince = 0;
  const googleOnly = () => !quranWanted() || (!quranLive() && Date.now() - liveSince > 12000);
  function status() {
    const on = listening && mode !== 'self';
    if (!on) liveSince = 0; else if (!liveSince) liveSince = Date.now();
    const g = on && googleOnly();
    document.body.classList.toggle('listening', on); document.body.classList.toggle('google', g);
    $('status').textContent = mode === 'self' ? 'Self-check' : on ? (g ? 'Listening · Google' : quranLive() ? 'Listening · Quran model' : 'Listening') : 'Ready';
  }
  setInterval(() => { if (listening) status(); }, 1500);
  function note(msg, isErr) { $('note').innerHTML = msg || ''; $('note').classList.toggle('show', !!msg); if (isErr) $('note').dataset.err = 1; else delete $('note').dataset.err; }
  let toastT = 0;
  function toastNote(msg) { note(msg); clearTimeout(toastT); toastT = setTimeout(() => note(''), 6000); }
  function addLog(e) {
    e.t = new Date().toLocaleTimeString(); log.push(e); if (log.length > 200) log.shift();
    if (TEST) window.__log = log;
    $('log').textContent = `${e.t}  ${e.at ? 'words ' + e.at + '  ' : ''}${e.result}${e.note ? '\nnote: ' + e.note : ''}\nheard: ${e.heard}\n\n` + $('log').textContent.slice(0, 20000);
  }

  // ---------- word sheet & summary ----------
  function openWord(i) {
    const w = W[i]; if (!w || w.st === 'p') return;
    $('wdWord').textContent = wordName(i);
    const fine = (w.hk || []).filter(h => h.ok || h.fixed).map(h => `<p class="fine">✓ ${esc(HUKM[h.kind][0])}${h.sec != null && h.his != null && h.kind !== 'mun' ? `: yours ${secs(h.sec)}, Husain bs about ${secs(h.his)}` : h.kind === 'mun' ? ': short, as Husain bs reads it' : ''}</p>`).join('');
    const hk = hkOf(i).map(h => { const s = hukmSay(h); return `<div class="hkL"><b>${esc(s.name)}</b>${esc(s.what[0].toUpperCase() + s.what.slice(1))}. ${esc(s.ask[0].toUpperCase() + s.ask.slice(1))}.</div>`; }).join('');
    $('wdBody').innerHTML = (w.st === 'ok' ? '<p>Recited correctly.</p>'
      : w.st === 'fixed' ? `<p>You got this word wrong first${w.heard ? ' (said <bdi class="ar">' + esc(w.heard) + '</bdi>)' : ''}, then fixed it.</p>`
      : w.st === 'ms' ? '<p>This word was skipped.</p>' : `<p>Mistake${w.heard ? ': you said <bdi class="ar">' + esc(w.heard) + '</bdi>' : ''}.</p>`) + hk + fine;
    $('wdHear').onclick = () => say(i, true);
    $('wdOk').onclick = () => { W[i] = { st: 'ok', everWrong: false, heard: '' }; $('wordDlg').close(); render(); };
    $('wdOk').style.display = w.st === 'ok' && !hk ? 'none' : '';
    $('wordDlg').showModal();
  }
  function finish() {
    stopListening();
    hideStop(); $('hkNote').className = '';
    const c = { ok: 0, fixed: 0 }; W.forEach(w => { if (w.st in c) c[w.st]++; });
    const mistakes = W.filter(w => w.everWrong).length, unread = W.filter(w => w.st === 'p').length;
    $('sRange').textContent = unitLabel;
    $('sBig').innerHTML = `<div><b>${c.ok}</b>Correct</div><div><b>${mistakes}</b>Mistakes</div><div><b>${c.fixed}</b>Fixed</div><div><b>${unread}</b>Not read</div>`;
    const byAyah = new Map();
    W.forEach((w, i) => {
      if (!w.everWrong) return;
      const a = refOf(i); if (!byAyah.has(a)) byAyah.set(a, []);
      byAyah.get(a).push(`<div class="rvW"><span class="qw">${esc(wordName(i))}</span> <small>${w.mk ? 'makharij (letters)' + (w.st === 'fixed' ? ', fixed' : '') : w.st === 'fixed' ? 'fixed after correction' : w.st === 'ms' ? 'skipped' : 'mistake'}${w.heard ? ' (said <bdi class="ar">' + esc(w.heard) + '</bdi>)' : ''}</small></div>`);
    });
    const hkBy = new Map();
    W.forEach((w, i) => { for (const h of hkOf(i)) { const a = refOf(i), s = hukmSay(h); if (!hkBy.has(a)) hkBy.set(a, []); hkBy.get(a).push(`<div class="rvW"><span class="qw">${esc(wordName(i))}</span> <small>${esc(s.name)}: ${esc(s.what)}</small></div>`); } });
    const list = m => [...m].map(([a, l]) => `<div class="rvA"><b>Ayah ${a}</b><div>${l.join('')}</div></div>`).join('');
    $('sRev').innerHTML = (byAyah.size ? '<h3>Revise</h3>' + list(byAyah) : `<b>${unread < W.length ? 'MashaAllah — no mistakes.' : 'Nothing recited yet.'}</b>`)
      + (hkSeen ? `<h3>Ahkam — ${hkBy.size ? 'against Husain bs\'s reading' : `all ${hkSeen} like Husain bs`}</h3>` + list(hkBy) : '');
    const hist = lsGet('emuhaffiz.hist', []);
    hist.unshift({ d: new Date().toISOString().slice(0, 16).replace('T', ' '), label: unitLabel, ok: c.ok, m: mistakes });
    lsSet('emuhaffiz.hist', hist.slice(0, 40)); showHist();
    $('sumDlg').showModal();
  }
  function showHist() {
    const h = lsGet('emuhaffiz.hist', []);
    $('histBox').style.display = h.length ? '' : 'none';
    $('hist').innerHTML = h.map(x => `<li>${esc(x.d)} — ${esc(x.label || (x.s + ' ' + x.a + '–' + x.b))}: ${x.ok} correct, ${x.m ?? 0} mistakes</li>`).join('');
  }

  // ---------- controls ----------
  let mainTap = 0;
  $('mainBtn').addEventListener('click', () => {
    if (mode === 'self') {
      if (selfPtr >= W.length) return;
      const a = passage[selfPtr][0]; while (selfPtr < W.length && passage[selfPtr][0] === a) selfPtr++;
      return render();
    }
    const now = Date.now(); if (now - (mainTap || 0) < 350) return; mainTap = now;   // a double tap
    if (listening || wantListen) stopListening(); else startListening();
  });
  $('hintBtn').addEventListener('click', () => {
    if (mode === 'self') { if (selfPtr < W.length) { selfPtr++; render(); } return; }
    let i = pos; while (hints.has(i) && i < W.length) i++;
    if (i < W.length) { hints.add(i); render(); }
  });
  $('doneBtn').addEventListener('click', finish);
  $('scGo').addEventListener('click', () => { hideStop(); if (!wantListen && mode === 'mic') startListening(); });
  $('scAgain').addEventListener('click', () => { if (stop) say(stop.i, true, stop.kind === 'hk'); });
  $('scRight').addEventListener('click', () => {
    if (!stop) return;
    if (stop.kind === 'hk') { W[stop.i] = { ...W[stop.i], hk: (W[stop.i].hk || []).map(h => ({ ...h, ok: true })) }; hideStop(); return render(); }
    W[stop.i] = { st: 'ok', everWrong: false, heard: '' }; pos = stop.i + 1; hideStop(); render();
  });
  $('mushaf').addEventListener('click', e => {
    const sp = e.target.closest('.w'); if (!sp) return;
    const i = +sp.dataset.i;
    if (mode === 'self') { if (i < selfPtr) { W[i] = W[i].st === 'wr' ? { st: 'ok', everWrong: false } : { st: 'wr', everWrong: true }; render(); } return; }
    openWord(i);
  });
  $('wdClose').addEventListener('click', () => $('wordDlg').close());
  $('sClose').addEventListener('click', () => $('sumDlg').close());
  $('sAgain').addEventListener('click', () => { $('sumDlg').close(); reset(); setMain(); });
  $('modeSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    stopListening();
    mode = b.dataset.m; [...$('modeSeg').children].forEach(x => x.classList.toggle('on', x === b));
    note(mode === 'self' ? 'Recite from memory, then tap <b>Reveal next ayah</b> to check yourself. Tap a word you got wrong to mark it red.' : '');
    reset(); setMain(); status();
  });
  ['serverUrl', 'serverToken'].forEach(id => {
    const saved = lsGet('tasmi.' + id, ''); if (saved) $(id).value = saved;
    $(id).addEventListener('change', () => { lsSet('tasmi.' + id, $(id).value.trim()); setServer(); });
  });
  $('serverTest').addEventListener('click', () => { setServer(); $('serverState').textContent = '— testing…'; try { TasmiNative.testServer(); } catch (e) {} });
  if ($('serverUrl').value) $('serverBox').open = true;
  setServer();
  $('linesOn').checked = lsGet('emuhaffiz.linesOn', true);
  // the words already marked stay marked: only the lines are laid out again
  $('linesOn').addEventListener('change', () => { lsSet('emuhaffiz.linesOn', $('linesOn').checked); relayout(); });
  let fitT = 0; addEventListener('resize', () => { clearTimeout(fitT); fitT = setTimeout(fitLines, 120); });
  if (document.fonts && document.fonts.ready) document.fonts.addEventListener('loadingdone', fitLines);
  ['hideT', 'voiceOn', 'quranOn', 'makharijOn', 'gopOn', 'ahkamOn', 'ahkamStop'].forEach(id => {
    const saved = lsGet('emuhaffiz.' + id, null); if (saved !== null) $(id).checked = saved;
    $(id).addEventListener('change', () => { lsSet('emuhaffiz.' + id, $(id).checked); if (id === 'quranOn') { lastWindowAt = 0; setLive(); } if (id === 'makharijOn' || id === 'gopOn' || id === 'ahkamOn') qt = null; tie(); render(); });
  });
  // (the ahkam are measured on the same scores as the harakat)
  function tie() { $('ahkamOn').disabled = !$('gopOn').checked; $('ahkamStop').disabled = !ahkamOn(); }
  tie();
  $('hkNote').addEventListener('click', () => { $('hkNote').className = ''; openWord(+$('hkNote').dataset.i); });
  $('surah').addEventListener('change', () => { $('from').value = 1; $('ayah').value = 1; $('to').value = SURAHS[+$('surah').value - 1][3]; build(); });
  ['unit', 'page', 'para', 'ruba', 'nisf', 'ayah', 'from', 'to'].forEach(id => $(id).addEventListener('change', build));
  $('prevU').addEventListener('click', () => step(-1));
  $('nextU').addEventListener('click', () => step(1));
  $('copyLog').addEventListener('click', () => {
    const text = JSON.stringify({ unit: unitLabel, page: location.origin + location.pathname, version: VER, ua: navigator.userAgent,
      model: ears_() ? (() => { try { return ears_().modelState(); } catch (e) { return 'yes'; } })() + ($('quranOn').checked ? '' : ' (switched off)') : 'none on this page: Google only', log,
      // what was measured of each hukm: [ayah, word, rule, right?, his seconds, Husain's at his speed]
      ahkam: ahkamOn() ? W.flatMap((w, i) => (w.hk || []).map(h => [refOf(i), wordName(i), h.kind, h.ok || !!h.fixed, h.sec, h.his])) : 'off', quranModelWindows: winLog.slice(-60) }, null, 1);
    if (window.__tasmiCopy && window.__tasmiCopy(text)) return toastNote('Log copied. Paste it to Claude.');
    navigator.clipboard.writeText(text)
      .then(() => toastNote('Log copied. Paste it to Claude.'), () => toastNote('Could not copy.'));
  });

  // on a Mac without the Quran model (the website, or the page left open after the server stopped): say so, and where to go
  const MAC_LINE = 'curl -fsSL https://raw.githubusercontent.com/hamzakalolwala/Tasmi-AI/claude/adoring-cray-26ezrk/server/run-on-mac.sh | bash';
  Promise.resolve(window.__macTried).then(() => {
    $('gOnly').hidden = !!ears_() || !/Macintosh/.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
  });
  $('gCopy').addEventListener('click', () => navigator.clipboard.writeText(MAC_LINE).then(() => { $('gCopy').textContent = 'Copied ✓'; }, () => { $('gCopy').textContent = 'Could not copy'; }));

  // ---------- start ----------
  (async () => {
    try { if (window.caches) caches.delete('emuhaffiz-tajweed-v2'); } catch (e) { /* the old tajweed model's download */ }
    try { [SURAHS, DIV] = await Promise.all([getJSON('surahs.json?v=' + VER), getJSON('divisions.json?v=' + VER)]); }
    catch (e) { $('status').textContent = 'Offline'; note('Could not load the Quran text — check your internet connection, then reload the page.', true); return; }
    try { LINES = await getJSON('lines.json?v=' + VER); } catch (e) { /* the text just runs on, without the mushaf's lines */ }
    START = [0, 1]; for (let n = 1; n < 114; n++) START.push(START[n] + SURAHS[n - 1][3]);
    $('surah').innerHTML = SURAHS.map(s => `<option value="${s[0]}">${s[0]}. ${s[2]} · ${s[1]}</option>`).join('');
    const sel = lsGet('tasmi.sel', null);
    if (sel) for (const [k, v] of Object.entries(sel)) if ($(k) && v != null) { const old = $(k).value; $(k).value = v; if ($(k).value !== String(v)) $(k).value = old; }
    try { await build(); } catch (e) { lsSet('tasmi.sel', null); $('unit').value = 'page'; $('page').value = 1; $('surah').value = 1; await build(); } showHist(); setMain(); status();
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) note('This browser has no speech recognition. Open the page in <b>Google Chrome</b>, or use <b>Self-check</b>.');
    Promise.resolve(window.__macTried).then(() => {
      const why = window.TasmiMac && TasmiMac.voiceError && TasmiMac.voiceError();
      if (why) note(`Husain bs's voice can't be played: ${esc(why)}. The computer's voice is used instead.`);
    });
    if (TEST) window.__app = { get pos() { return pos; }, get W() { return W; }, get passage() { return passage; }, get S() { return S; },
      get T() { return T; }, get stop() { return stop; }, get listening() { return listening; }, hukm: l => { ahkam(l); render(); } };
  })();
})();
