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
  let SURAHS = [], DIV = null, LINES = null, GL = null, START = [], S = [], passage = [], T = [], W = [], spans = [];
  let pos = 0, mode = 'mic', listening = false, selfPtr = 0, hints = new Set(), stop = null, unitLabel = '';
  let heardFinal = '', interim = '', live = null, muted = false;
  const ears_ = () => (window.TasmiNative && TasmiNative.setLive ? TasmiNative : window.TasmiMac) || null;
  const log = [];
  // (the text writes the open tanweens with other marks — ٗ ٞ ٖ — that the font lacks or draws as something else)
  const TANWEEN = { '\u0657': '\u08F0', '\u065E': '\u08F1', '\u0656': '\u08F2' };
  const shown = (a, k) => a.d[k].replace(/[\u0656\u0657\u065E]/g, c => TANWEEN[c]), disp = (ai, k) => shown(S[ai], k);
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
  /** An open test: from an ayah found with the microphone button, on through the mushaf until Finish. r: the ayat loaded (10
   *  pages at a time), a: its first word here, land: where he may go on from (the ayah again, or after it), carry: the words
   *  of the pages before these */
  let run = null;
  function chosen() {
    if (run) return { r: run.r, label: '' };
    const u = clampInputs(), j = +$('para').value, sn = +$('surah').value;
    if (u === 'page') return { r: DIV.page[+$('page').value - 1], label: 'Safha ' + $('page').value };
    if (u === 'juz') return { r: DIV.juz[j - 1], label: 'Para ' + j };
    if (u === 'ruba') { const q = (j - 1) * 8 + (+$('ruba').value - 1) * 2; return { r: [DIV.rub[q][0], DIV.rub[q + 1][1]], label: `Para ${j}, ruba ${$('ruba').value}` }; }
    if (u === 'nisf') { const q = (j - 1) * 8 + (+$('nisf').value - 1) * 4; return { r: [DIV.rub[q][0], DIV.rub[q + 3][1]], label: `Para ${j}, nisf ${$('nisf').value}` }; }
    if (u === 'ayah') { const id = idOf(sn, +$('ayah').value); return { r: [id, id], label: '' }; }
    return { r: [idOf(sn, +$('from').value), idOf(sn, +$('to').value)], label: '' };
  }
  function step(d, keep) {
    if (run) { const id = d > 0 ? run.r[1] + 1 : run.r[0] - 1; run = null; return id >= 1 && id <= 6236 ? goTo(...sa(id), 0) : build(keep); }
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
    return build(keep);
  }
  /** show the part (safha, ruba, …) that holds this ayah, and carry on from its word k — the microphone stays on */
  async function goTo(sn, an, k) {
    run = null; aim(sn, an);
    await build(true);
    pos = Math.max(0, passage.findIndex(([ai, x]) => S[ai].sn === sn && S[ai].an === an && x === k));
    setMain(); render();
  }
  function aim(sn, an) {
    const id = idOf(sn, an), u = $('unit').value, inside = r => id >= r[0] && id <= r[1];
    if (u === 'page') $('page').value = DIV.page.findIndex(inside) + 1;
    else if (u === 'juz') $('para').value = DIV.juz.findIndex(inside) + 1;
    else if (u === 'ruba' || u === 'nisf') { const q = DIV.rub.findIndex(inside); $('para').value = (q >> 3) + 1; $(u).value = u === 'ruba' ? ((q % 8) >> 1) + 1 : ((q % 8) >> 2) + 1; }
    else {
      const len = u === 'range' ? +$('to').value - +$('from').value : 0;
      $('surah').value = sn; $('ayah').value = an; $('from').value = an; $('to').value = Math.min(SURAHS[sn - 1][3], an + len);
    }
  }
  /** the open test from this ayah on; said: how many of its words he has just recited (he may go on after them, or begin
   *  the ayah again); carry: the test is already going on, these are the words before */
  async function startRun(sn, an, said, carry) {
    aim(sn, an);
    const id = idOf(sn, an), pg = DIV.page.findIndex(r => id >= r[0] && id <= r[1]);
    run = { sn: carry ? run.sn : sn, an: carry ? run.an : an, r: [DIV.page[pg][0], DIV.page[Math.min(603, pg + 9)][1]], carry: carry || [] };
    const my = run; await build(true); if (run !== my || !S.length) return false;
    run.a = pos = Math.max(0, passage.findIndex(([ai]) => S[ai].sn === sn && S[ai].an === an));
    run.land = carry ? null : { b: Math.min(passage.length, pos + said), n: 0 };
    if (!listening) startListening();
    setMain(); render(); return true;
  }
  /** the first words of an open test: from where does he go on? hits: the places (recite.js finder) they fit; last: judge
   *  them anyway. false = not clear yet */
  function landed(hits, last) {
    const g0 = gpos(0), a = run.a, b = run.land.b, h = hits.find(x => x.from >= g0 + a - 2 && x.from <= g0 + b + 8);
    if (!h && !last) return false;
    // (after the ayah he recited: the first words may have been said before the microphone was on again)
    if (h) { let c = Math.max(a, h.from - g0); if (c > b && c <= b + 4) { for (let i = b; i < c; i++) mark(i, 'ok'); } pos = c; }
    run.a = Math.min(pos, b); run.land = null; if (qt) qt.forget(0); qt = null;
    return true;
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
  async function build(keep) {
    if (typeof keep !== 'boolean') run = null;              // (chosen by hand)
    showSel();
    const { r: [f, l], label } = chosen();
    const [s0, a0] = sa(f), [s1, a1] = sa(l);
    const newLabel = run ? `From ${SURAHS[run.sn - 1][2]} ${run.sn}:${run.an} · Until you tap Finish` : (label ? label + ' · ' : '') + `${SURAHS[s0 - 1][2]} ${ayahRef(s0, a0)}` + (f !== l ? ` – ${s1 !== s0 ? SURAHS[s1 - 1][2] + ' ' : ''}${ayahRef(s1, a1)}` : '');
    lsSet('tasmi.sel', { unit: $('unit').value, page: $('page').value, para: $('para').value, ruba: $('ruba').value, nisf: $('nisf').value,
      surah: $('surah').value, ayah: $('ayah').value, from: $('from').value, to: $('to').value });
    const token = (build.token = (build.token || 0) + 1);
    const ayat = [], pre = [], post = [], pgOf = id => DIV.page.find(x => id >= x[0] && id <= x[1]), f0 = LINES ? pgOf(f)[0] : f, l1 = LINES ? pgOf(l)[1] : l;
    try {
      const [p0, b0] = sa(f0), [p1, b1] = sa(l1);
      for (let sn = p0; sn <= p1; sn++) loadSurah(sn).catch(() => {});   // (all at once)
      for (let sn = p0; sn <= p1; sn++) {
        const data = await loadSurah(sn).catch(e => { if (sn >= s0 && sn <= s1) throw e; });
        if (!data) continue;                                 // (only a neighbour on the page: the part itself is here)
        for (let an = sn === p0 ? b0 : 1; an <= (sn === p1 ? b1 : data.length); an++) { const id = idOf(sn, an); (id < f ? pre : id > l ? post : ayat).push(data[an - 1]); }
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
    AP.last = null;
    if (keep !== true && (listening || wantListen)) stopListening();
    S = ayat; PRE = pre; POST = post; passage = [];
    S.forEach((a, ai) => a.d.forEach((_, k) => passage.push([ai, k])));
    T = Recite.tokens(S, passage);
    layout();
    reset(); setMain();
  }
  /** the passage's words on sheets, one per page of the printed mushaf, each fitted to the screen: nothing scrolls. In
   *  its printed lines ("Mushaf lines") or running on */
  const BASMALA = 'بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ';
  // the page is always the whole printed page: the ayat on it outside the part (PRE, POST) are shown, and not tested (ctx)
  let PRE = [], POST = [], ctx = [];
  let sheets = [], sheetOf = [], view = 0, picked = 0;      // the sheet shown; when he last turned one by hand
  function layout() {
    const box = $('mushaf'); box.innerHTML = ''; spans = []; sheets = []; sheetOf = []; ctx = [];
    const byLine = !!LINES && $('linesOn').checked;
    let into = null, lineId = 0, page = null;
    const all = []; for (const a of PRE) a.d.forEach((_, k) => all.push([a, k, -1]));
    passage.forEach(([ai, k], i) => all.push([S[ai], k, i])); for (const a of POST) a.d.forEach((_, k) => all.push([a, k, -1]));
    all.forEach(([a, k, i], n) => {
      const id = LINES ? lineOf(a, k) : (n / 130 | 0) << 4;
      if (id >> 4 !== page) {
        page = id >> 4; lineId = 0;
        const sh = document.createElement('div'); sh.className = 'sheet ' + (byLine ? 'lines' : 'run'); sh.dataset.page = LINES ? page : '';
        sheets.push(sh); box.appendChild(sh); into = sh;
        if (!byLine) { into = document.createElement('div'); sh.appendChild(into); }
      }
      const sheet = sheets[sheets.length - 1];
      if (k === 0 && a.an === 1) {
        const add = (c, t) => { const h = document.createElement('div'); h.className = c; h.innerHTML = t; (byLine ? sheet : into).appendChild(h); };
        add('sh', `<span>سورة ${SURAHS[a.sn - 1][1]}</span>`); lineId = 0;
        if (a.sn !== 1 && a.sn !== 9) add('sh bs', BASMALA);
      }
      if (byLine && id !== lineId) { into = document.createElement('div'); into.className = 'ln'; into.dataset.line = id; sheet.appendChild(into); lineId = id; }
      const sp = document.createElement('span'); sp.className = i < 0 ? 'cx' : 'w p'; if (i >= 0) sp.dataset.i = i;
      const t = document.createElement('i'); t.textContent = shown(a, k); sp.appendChild(t);
      if (i < 0) ctx.push([sp, a, k, sheets.length - 1]); else { spans.push(sp); sheetOf.push(sheets.length - 1); } into.appendChild(sp); into.appendChild(document.createTextNode(' '));
      if (k === a.d.length - 1) {
        const am = document.createElement('span'); am.className = i < 0 ? 'am cxa' : 'am'; am.textContent = a.an.toLocaleString('ar-EG');
        into.appendChild(am); into.appendChild(document.createTextNode(' '));
      }
    });
    if (LINES && sheets.length > 1) sheets.forEach(sh => { const e = document.createElement('div'); e.className = 'pg'; e.textContent = (+sh.dataset.page).toLocaleString('ar-EG'); sh.appendChild(e); });
    view = -1; showSheet(0);
  }
  function showSheet(n) {
    n = Math.max(0, Math.min(sheets.length - 1, n)); if (n === view) return;
    view = n; sheets.forEach((x, k) => x.classList.toggle('on', k === n)); fitLines();
    dress(n); dress(n + 1);
  }
  // the letters of the printed mushaf: the King Fahd Complex made a font for each page, every word one drawing as the
  // calligrapher wrote it (site/glyphs.json has the codes). From quran.com's font server, kept by the browser for a
  // year; without them (offline) the words stay in Amiri. "Tajweed colours" = the same letters with the rules coloured.
  const QCF = 'https://verses.quran.foundation/fonts/quran/hafs/', fonts = {};
  const canColour = !!(window.CSS && CSS.supports && CSS.supports('font-tech(color-COLRv0)'));
  function pageFont(p, plain) {
    const v = !plain && $('colourOn').checked && canColour ? 'v4/colrv1' : 'v2', id = `qcf-${v.slice(0, 2)}-${p}`;
    return fonts[id] = fonts[id] || new FontFace(id, `url(${QCF}${v}/woff2/p${p}.woff2)`).load()
      .then(f => { document.fonts.add(f); return id; }, () => { setTimeout(() => delete fonts[id], 20000); return null; });
  }
  async function dress(n) {
    const sh = sheets[n]; if (!GL || !sh || !sh.classList.contains('lines')) return;
    const bs = sh.querySelector('.bs');
    if (!sh.dataset.font) { sh.classList.add('wait'); setTimeout(() => sh.classList.remove('wait'), 1500); }   // (not first one script, then the other)
    const [f, f1, f2] = await Promise.all([pageFont(+sh.dataset.page), bs ? pageFont(1) : null, pageFont(+sh.dataset.page, true)]);
    if (f && f !== sh.dataset.font && sheets[n] === sh) {
      const put = (sp, a, k) => {
        const g = GL[a.sn - 1][a.an - 1].split('|');
        const pl = g[k][0] === '~';                            // (its coloured drawing is faulty: the plain one)
        sp.firstChild.textContent = pl ? g[k].slice(1) : g[k]; sp.firstChild.style.fontFamily = pl && f2 ? `"${f2}"` : ''; sp.setAttribute('aria-label', shown(a, k));
        if (k === a.d.length - 1) { const e = sp.nextElementSibling; if (e) e.textContent = g[k + 1]; }
      };
      spans.forEach((sp, i) => { if (sheetOf[i] === n) put(sp, S[passage[i][0]], passage[i][1]); });
      ctx.forEach(([sp, a, k, sn]) => { if (sn === n) put(sp, a, k); });
      if (f1) sh.querySelectorAll('.bs').forEach(b => { b.style.fontFamily = f1; b.textContent = GL[0][0].split('|').slice(0, 4).join(' '); });
      sh.dataset.font = f; sh.style.fontFamily = `"${f}"`; sh.classList.add('qcf');
      if (n === view) fitLines();
    }
    sh.classList.remove('wait');
  }
  /** page × 16 + line of a word in the printed Madani mushaf (site/lines.json) */
  function lineOf(a, k) { const r = LINES[a.sn - 1][a.an - 1]; let j = 0; while (j < r.length - 2 && k >= r[j + 1]) { k -= r[j + 1]; j += 2; } return r[j]; }
  /** the shown sheet at the largest text size that fits the screen both ways. Mushaf lines: a few long ones a little
   *  smaller, the words spread over the line; a line the passage starts or ends inside keeps its words at that end */
  function fitLines() {
    const bar = document.querySelector('.bar-b').getBoundingClientRect().height;
    if (bar) document.documentElement.style.setProperty('--bar-h', Math.ceil(bar) + 'px');
    const box = $('mushaf'), sh = sheets[view]; if (!sh) return;
    const cs = getComputedStyle(sh), H = box.clientHeight - parseFloat(cs.paddingTop) * 2 - 2, edge = parseFloat(cs.paddingLeft) * 2 + 2;
    let width = box.clientWidth - edge; if (width <= 0 || H <= 0) return; sh.style.maxWidth = '';
    const set = (fs, lh) => { sh.style.setProperty('--fs', fs.toFixed(2) + 'px'); sh.style.setProperty('--lh', lh.toFixed(3)); };
    const L = [...sh.querySelectorAll('.ln')];
    if (!L.length) {                                         // running text: the size is searched for
      const t = sh.firstChild; let lo = 9, hi = 34;
      for (let n = 0; n < 8; n++) { const m = (lo + hi) / 2; set(m, 2.1); if (sh.offsetHeight && t.offsetHeight + (sh.children.length > 1 ? 18 : 0) <= H) lo = m; else hi = m; }
      return set(lo, 2.1);
    }
    set(20, 2); L.forEach(l => { l.style.fontSize = ''; l.style.maxWidth = ''; l.className = 'ln fit'; });
    const w = L.map(l => l.getBoundingClientRect().width / 20);       // each line's width per px of text size
    const sorted = [...w].sort((a, b) => a - b), usual = sorted[Math.floor(0.9 * (sorted.length - 1))];
    const row = (H - (sh.querySelector('.pg') ? 18 : 0)) / (L.length + sh.querySelectorAll('.sh').length);   // the height each line has
    const fs = Math.min(38, width / usual, row / 1.7);
    if (fs < width / usual) { width = Math.ceil(usual * fs); L.forEach(l => { l.style.maxWidth = width + 'px'; }); }   // the page keeps its shape, centred
    if (L.length > 7) sh.style.maxWidth = Math.ceil(width) + edge + 'px';      // the card is the page: no wider than its lines
    set(fs, Math.min(2.4, row / fs));
    // beside the place kept for the stop card, but in the middle of the window when there is room
    sh.style.left = ''; const r = sh.getBoundingClientRect(), b = box.getBoundingClientRect();
    sh.style.left = Math.round(Math.max(0, Math.min(innerWidth / 2 - (r.left + r.right) / 2, b.right - r.right))) + 'px';
    // does the passage start inside a printed line (the ayah before ends on it)?
    const a0 = PRE[0] || S[0], inside = view === 0 && a0.an > 1 && LINES[a0.sn - 1][a0.an - 2].slice(-2)[0] === lineOf(a0, 0);
    const z = POST[POST.length - 1] || S[S.length - 1], nx = LINES[z.sn - 1][z.an], end = view === sheets.length - 1 && nx && nx[0] === LINES[z.sn - 1][z.an - 1].slice(-2)[0];   // … or end inside one?
    L.forEach((l, x) => {
      const short = w[x] * fs < width * 0.72, first2 = l.dataset.line >> 4 <= 2;   // (pages 1 and 2 are centred in the mushaf)
      l.className = 'ln' + (first2 ? ' mid' : !short ? '' : x === 0 && inside ? ' tail' : x === L.length - 1 && end ? ' head' : ' mid');
      if (w[x] * fs > width) l.style.fontSize = (width / w[x]).toFixed(2) + 'px';
    });
  }
  function relayout() { layout(); render(); }
  function reset() {
    W = passage.map(() => ({ st: 'p', everWrong: false, heard: '' }));
    if (typeof verdicts !== 'undefined') redo = {};
    hkSeen = 0; tailTill = 0; hkGap = null; trail.length = 0; $('hkNote').className = '';
    found = null; kept = false; $('seekBox').hidden = true;
    pos = (run && run.a) || 0; selfPtr = 0; picked = 0; hints = new Set(); heardFinal = ''; interim = ''; dropN = 0; live = null; hideStop();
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
    if (seek) seekEnd(); $('seekBox').hidden = true; if (!run) found = null;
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
      if (seek) seekEnd();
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
    if (run && run.land) {                                  // an open test begins: from where does he go on?
      if (!FT) { loadText(); if (!final) return render(); }
      const q = Recite.words(text).map(Recite.norm).join('');
      if (!landed(FT ? FT.places(q, true) : [], final)) return render();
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
        if (pos >= passage.length && run) { addLog(entry); return runOn(); }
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
    else W[i] = { ...(w.muta ? { muta: w.muta } : {}), st, everWrong: true, heard: heard || w.heard, tries: (w.tries || 0) + 1 };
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
  let qt = null, lastWindowAt = 0, googleDone = '', googleNow = '', stuck = 0, weak = false, modelHeard = '', decided = null;
  let redo = {};                       // mistakes behind his place, heard right again: in how many windows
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
    if (seek) { if (!ev.error) seekWindow(ev); return; }
    if (muted || !wantListen || mode !== 'mic' || !quranWanted() || ev.error) return;
    if (pos >= passage.length && Date.now() > tailTill) { roam(ev); return; }
    // the sounds model (server/phonemes.py) writes sounds, checked against the passage's expected sounds
    const sounds = typeof ev.ph === 'string';
    if (sounds && PUfor !== passage) {
      const want = passage, sns = [...new Set(S.map(a => a.sn))];
      if (PUloading !== want) {
        PUloading = want;
        Promise.all(sns.map(loadPhon)).then(ds => {
          if (passage !== want) return;
          const by = {}; sns.forEach((sn, k) => { by[sn] = ds[k]; });
          PU = Recite.phUnits(S, passage, (sn, an) => by[sn][an - 1]); PUfor = want; qt = null; loadFinder();
        }).catch(() => { PUloading = null; });
      }
      return;
    }
    if (qt && qt.sounds !== sounds) qt = null;
    if (!qt) { qt = Recite.tracker(T, passage.length, { makharij: $('makharijOn').checked, ph: sounds ? PU : null, hukm: sounds && ahkamOn(), heavy: i => heavyOf(i).find(c => c === 'A' || c === 'a'), lehja: lehjaSet() }); qt.sounds = sounds; }
    if (run && run.land && sounds) {                        // an open test begins: from where does he go on?
      if (!FD) { loadFinder(); return; }
      lastWindowAt = Date.now(); if (ev.ph.length < 12) return render();
      if (!landed(FD.places(ev.ph), ++run.land.n > 9)) return render();
      return window_(ev);
    }
    // basmala / isti'adha before the passage are not part of it (in al-Fatiha the basmala is ayah 1)
    let fatiha = false;
    for (let i = Math.max(0, pos - 8); i <= Math.min(pos, passage.length - 1); i++) { const x = S[passage[i][0]]; if (x.sn === 1 && x.an <= 2) fatiha = true; }
    ev.text = Recite.unloop(ev.text);
    const text = fatiha ? ev.text : Recite.withoutPreamble(ev.text);
    const before = pos;
    const r = qt.feed(pos, sounds ? ev.ph : Recite.prep(text), !!ev.full || cutByGap(ev), performance.now() / 1000, sounds && $('gopOn').checked ? ev.lp : null, ev.hv);
    if (sounds && r.stop && r.stop.heard) { r.stop.said = r.stop.heard; r.stop.heard = prettyPh(r.stop.heard); }
    if (before >= passage.length) { ahkam(r.hukm); roam(ev); return render(); }   // (past the end: only the last word's ahkam were still to come)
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
    // he went back to a mistake and said it right: fixed (its card has gone, his place stays)
    const said = {}; for (const [w, st] of r.line || []) said[w] = st;
    for (let i = Math.max(0, pos - 20); i < pos; i++) {
      if (!/^(wr|ms)$/.test(W[i].st) || !said[i]) continue;
      redo[i] = said[i] === 'ok' && !(r.edge || []).includes(i) ? (redo[i] || 0) + 1 : 0;
      if (redo[i] >= 2) { mark(i, 'ok'); delete redo[i]; if (stop && stop.i === i) hideStop(); }
    }
    if (r.pos < before) return render();
    // in another ayah altogether: told once — then its words aren't judged here (a word of it like one here isn't his place)
    const gone = sounds && r.quality < 0.75 && before < passage.length ? away(ev) : (AW = null);
    if (gone && (stop || /^(wr|ms)$/.test(W[before].st))) return render();
    for (let i = pos; i < r.pos; i++) mark(i, 'ok');
    let moved = r.pos > pos;
    if (moved && !r.stop) hkGap = null;                     // (moved up to a missing word: a word half heard before the stop)
    pos = r.pos;
    const on = afterGap(r);
    if (on > pos) {
      addLog({ heard: '', result: `${on - pos === 1 ? wordName(pos) : `words ${pos + 1}–${on}`} not heard — the microphone was off while the word before was being corrected; not counted as skipped` });
      for (; pos < on; pos++) { qt.accept(pos); if (!/^(wr|ms)$/.test(W[pos].st)) mark(pos, 'ok'); }   // (a mistake stays one)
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
    // the live line says what was decided, word by word — not the model's raw guess: that showed "mistakes" the judge
    // then didn't count (the scores say it isn't sure), or not yet. Red = counted as a mistake; … = not decided yet
    modelHeard = sounds ? prettyPh(ev.ph) : ev.text; decided = null;
    if (sounds && r.line && r.line.length) {
      const L = r.line, lastOk = Math.max(-1, ...L.filter(x => x[1] === 'ok').map(x => x[0]));
      decided = L.slice(-9).map(([w, st, h]) => st === 'ok' ? `<i>${wordName(w)}</i>` : w > lastOk ? '<i>…</i>' : st === 'ms' ? `<s>${wordName(w)}</s>` : `<b>${prettyPh(h) || wordName(w)}</b>`).join(' ');
    }
    // (the end may come from a window or from the Google rescue above)
    const done = before < passage.length && pos >= passage.length;
    if (done) {                                             // done: the model can rest — once the last word's madd is measured
      // (auto page: it goes on listening for the next part)
      const rest = () => { tailTill = 0; try { if (pos >= passage.length && !(sounds && goesOn())) ears_().setLive(false); } catch (e) {} };
      if (sounds && ahkamOn() && ev.lp) { tailTill = Date.now() + 2500; setTimeout(rest, 2500); } else rest();
    }
    if (moved || done) { hideStop(); if (done && !run) toastNote('MashaAllah, you reached the end. Tap <b>Finish</b> for your result, or <b>Next</b> for the next part.'); }
    ahkam(r.hukm, !!r.stop);                                // (after hideStop above: its own card stays)
    if (sounds && !done && !moved && roam(ev)) return;
    if (gone && gone.held && !done && !moved && !r.stop) return quranStop({ wi: pos, kind: 'ms', heard: '', away: gone }, ev.text, ev.ph, r);
    if (r.stop) return quranStop(r.stop, ev.text, ev.ph, r);
    render();
  }
  window.__tasmiWindow = window_;

  // ---------- where in the Quran is he? Auto page, and mutashabihat (recite.js: finder; site/find.json) ----------
  let FD = null, FDloading = false;
  function loadFinder() {
    if (FD || FDloading) return; FDloading = true;
    getJSON('find.json?v=' + VER).then(q => { FD = Recite.finder(q); }).catch(() => { FDloading = false; });
  }
  const placeName = w => `${SURAHS[FD.words[w][0] - 1][2]} ${FD.words[w][0]}:${FD.words[w][1]}`;
  const gpos = i => { const [ai, k] = passage[Math.min(i, passage.length - 1)]; return (FD || FT).idx(S[ai].sn, S[ai].an, k) + (i >= passage.length ? 1 : 0); };
  const AP = { last: null, busy: false };
  /** Auto page: this part is finished and he goes straight on → the next one opens by itself. Only then: during a tasmi the
   *  page never leaves its part (Hamza: "the test should be finished first") — another ayah there is a mistake to be told
   *  (mutashabihat) — and any other ayah is opened with the microphone button (seek, below). `near`: at the last 3 words
   *  he has already gone on — a last word heard badly must not keep him here. */
  /** after the last word: on into what follows? (ayah to ayah ends at the ayah chosen) */
  const goesOn = () => !!run || ($('autoPage').checked && $('unit').value !== 'range');
  function roam(ev) {
    if (typeof ev.ph !== 'string' || !passage.length) return false;
    if (!FD) { loadFinder(); return false; }
    if (!goesOn() || AP.busy) return false;
    const now = Date.now(), done = pos >= passage.length, near = !done && pos > 0 && passage.length - pos <= 3;
    if (!done && !near) { AP.last = null; return false; }
    const h = Recite.phFold(Recite.phNorm(ev.ph)), g1 = gpos(0) + passage.length;
    let hit = null;
    for (const L of near ? [36, 28] : [36, 26, 18]) {
      if (h.length < L) continue;
      const hits = FD.locate(h.slice(-L), near ? 0.15 : 0.2); if (!hits.length) continue;
      hit = hits.find(x => x.err <= hits[0].err + 0.06 && x.to >= g1 + (near ? 3 : 1) && x.from <= g1 + (near ? 15 : 40));
      if (hit) break;
    }
    if (!hit) return false;
    const was = AP.last; AP.last = { to: hit.to, t: was && hit.to >= was.to - 2 && hit.to <= was.to + 14 ? was.t : now };
    if (now - AP.last.t < (near ? 1000 : 500)) return false;
    if (run) { AP.last = null; runOn(); return true; }
    AP.busy = true; const old = keepResult(), [sn, an] = FD.words[g1];
    // (he goes on from the first word of the next part: what he said while it was being found is in the window still)
    goTo(sn, an, 0).then(() => {
      AP.busy = false; AP.last = null;
      addLog({ heard: prettyPh(ev.ph), result: `auto page → ${unitLabel}, from ${placeName(g1)}` });
      toastNote(`${old}Now on <b>${esc(unitLabel)}</b>.`);
    }, () => { AP.busy = false; });
    return true;
  }
  /** in the middle of the part he recites an ayah from outside it (none of it fits here): the place, once it has held for a
   *  moment. The tracker waits for right words after a missing one, and here none come */
  let AW = null;
  function away(ev) {
    if (!FD) { loadFinder(); return null; }
    const h = Recite.phFold(Recite.phNorm(Recite.phWithoutPreamble(ev.ph, PU, pos, false))).slice(-24), g0 = gpos(0), g1 = g0 + passage.length, fresh = pos === 0;
    if (h.length < 24) { AW = null; return null; }
    const hits = FD.locate(h, 0.13).filter(x => (x.to < g0 - (fresh ? 40 : 0) || x.from >= g1) && !/^(1:1|27:30)$/.test(FD.words[x.to].slice(0, 2).join(':')));
    if (!hits.length || FD.inside(h, FD.at[g0], FD.at[g1]).err / 24 < hits[0].err + 0.2) { AW = null; return null; }
    if (!AW) AW = Date.now();
    return { held: Date.now() - AW >= (fresh ? 2000 : 500), w: hits[0].to, more: hits.filter(x => x.err <= hits[0].err + 0.02).length - 1, went: true };
  }
  /** Mutashabihat: the word he said here is what the same words are followed by in another ayah → that ayah */
  function mutashabih(wi, heard, ph) {
    if (!FD || !$('mutaOn').checked || wi >= passage.length) return null;
    const g = gpos(wi), g0 = gpos(0);
    if (heard) { const l = FD.similar(g, heard); if (l.length) return { w: l[0].w, more: l.length - 1 }; }
    // the word wasn't heard here at all: has he gone on in another ayah?
    const h = Recite.phFold(Recite.phNorm(ph)); if (h.length < 24) return null;
    const hits = FD.locate(h.slice(-24), 0.13).filter(x => x.to < g - 12 || x.from > g + 25); if (!hits.length) return null;
    const here = FD.inside(h.slice(-24), FD.at[Math.max(g0, g - 12)], FD.at[Math.min(FD.words.length, g + 25)]);
    return here.err / 24 > hits[0].err + 0.2 ? { w: hits[0].to, more: 0, went: true } : null;
  }
  /** both ayat side by side: a few words before, the word, a few after */
  async function showMuta(wi, m) {
    const [sn, an, k] = FD.words[m.w], my = stop, su = await loadSurah(sn); if (stop !== my || !my) return;
    const dress = t => t.replace(/[\u0656\u0657\u065E]/g, c => TANWEEN[c]);
    const [ai, k0] = passage[wi], part = (d, x, c) => `<bdi class="mq">${x > 5 ? '… ' : ''}${d.slice(Math.max(0, x - 5), x).map(t => esc(dress(t))).join(' ')} <b class="${c}">${esc(dress(d[x]))}</b> ${d.slice(x + 1, x + 4).map(t => esc(dress(t))).join(' ')}${x + 4 < d.length ? ' …' : ''}</bdi>`;
    const name = (s, a) => `${SURAHS[s - 1][2]} ${s}:${a}`;
    $('scMuta').innerHTML = `<div class="mt">You went into another ayah</div>
      <div class="mr"><small>Here · ${esc(name(S[ai].sn, S[ai].an))}</small>${part(S[ai].d, k0, 'g')}</div>
      <div class="mr o"><small>That is · ${esc(name(sn, an))}${m.more ? ` (and ${m.more} other place${m.more > 1 ? 's' : ''})` : ''}</small>${part(su[an - 1].d, k, 'r')}</div>`;
    $('scMuta').hidden = false; $('scTitle').textContent = `Mutashabihat · ayah ${refOf(wi)}`;
    W[wi] = { ...W[wi], muta: [sn, an, k] };
    addLog({ heard: '', result: `mutashabihat: ${wordName(wi)} at ${refOf(wi)} — said as in ${name(sn, an)}` });
  }

  // ---------- the microphone button: hold it, recite any ayah, let go → that ayah opens. Not during a tasmi ----------
  // What was said is looked up in the whole Quran: the sounds (the Quran model, find.json) and the words the browser's
  // recognition wrote (text.json) — whichever is sure. A short tap keeps it listening until the ayah is found.
  let pickSaid = 0, seek = null, SL = null, FT = null, FTload = null, found = null, kept = false;
  const loadText = () => FTload || (FTload = getJSON('text.json?v=' + VER).then(q => { FT = Recite.finder(q, true); }).catch(() => { FTload = null; }));
  const seekable = () => mode === 'self' ? !selfPtr || selfPtr >= W.length : !(listening || wantListen) || pos >= passage.length || (!!run && !run.carry.length && !stop && W.every(w => w.st === 'p'));
  const refName = (sn, an) => `${SURAHS[sn - 1][2]} ${sn}:${an}`;
  const seekText = () => Recite.withoutPreamble((seek.said + ' ' + seek.now).trim()) || (seek.said + ' ' + seek.now).trim();
  function seekStart() {
    if (seek) seekEnd(); if (!passage.length || !seekable()) return;
    if (listening || wantListen) stopListening();
    sayToken++; muted = false; note('');
    const my = seek = { t: Date.now(), said: '', now: '', hist: [], latch: false, ask: false, up: 0, sure: null };
    loadText(); if (quranWanted()) loadFinder();
    try { navigator.permissions.query({ name: 'microphone' }).then(p => { if (p.state === 'prompt') my.ask = true; }, () => {}); } catch (e) {}
    if (!SL) {
      SL = makeListener();
      if (SL) {
        SL.onPartial(t => { if (seek) { seek.now = t; seekShow(); } });
        SL.onFinal(t => { if (seek) { seek.said += ' ' + t; seek.now = ''; seekShow(); } });
        SL.onState(({ state, reason }) => { if (seek && state === 'idle' && reason !== 'stopped' && !quranWanted()) seekEnd(NOTES[reason] ? NOTES[reason].replace(/tap <b>Continue<\/b>/g, 'try again').replace(/Tap <b>Continue<\/b>[^.]*\./g, 'Try again.') : ''); });
      }
    }
    if (!SL && !quranWanted()) return seekEnd('This browser has no speech recognition. Open the page in <b>Google Chrome</b>.');
    if (SL) SL.start(); if (quranWanted()) { try { ears_().setLive(true); } catch (e) {} }
    my.timer = setInterval(seekTick, 100); keepAwake(true); render(); seekShow();
  }
  function seekEnd(msg) {
    if (!seek) return; clearInterval(seek.timer); seek = null;
    if (SL) SL.stop(); try { if (ears_()) ears_().setLive(false); } catch (e) {}
    keepAwake(false); $('seekBox').hidden = true; if (msg) note(msg, true); render();
  }
  /** a window of the Quran model while the button is held: the places its sounds fit */
  function seekWindow(ev) {
    if (typeof ev.ph === 'string') { if (FD && ev.ph) { const p = FD.places(ev.ph); if (p.length) seek.hist.push(p); } seek.snd = prettyPh(ev.ph); }
    else if (ev.text) { const t = Recite.unloop(ev.text); if (t.length > seek.said.length + seek.now.length && !SL) seek.now = t; }
    seekShow();
  }
  /** the ayat it can be: [[sn, an]…] — one when it is clear */
  function seekWhere() {
    const F = FD || FT; if (!F) return [];
    // sounds: the last clear place, then back through the earlier windows to where he began
    const H = seek.hist; let s = [];
    for (let i = H.length - 1; i >= 0 && !s.length; i--) if (H[i].length === 1) s = [{ ...H[i][0], i }];
    if (s.length) { const c = s[0]; c.end = c.to; for (let i = c.i + 1; i < H.length; i++) { const e = H[i].find(x => x.to >= c.end - 1 && x.to <= c.end + 12); if (e) c.end = Math.max(c.end, e.to); } for (let i = c.i - 1; i >= 0; i--) { const e = H[i].find(x => x.from <= c.from + 1 && x.from >= c.from - 12); if (e) c.from = Math.min(c.from, e.from); } }
    else if (H.length) s = H[H.length - 1];
    const q = Recite.words(seekText()).map(Recite.norm).join(''), t = FT && q ? FT.places(q, true) : [];
    let c = s.length && t.length ? (s.length === 1 && t.length === 1 ? (t[0].from < s[0].from && t[0].from > s[0].from - 80 ? t : s) : s.length === 1 ? s : t.length === 1 ? t : s.length < t.length ? s : t) : s.length ? s : t;
    const out = new Map();
    for (const x of c) {
      let [sn, an, k] = F.words[x.from]; const nx = F.words[x.from + 1];
      if (k && nx && x.to > x.from && !nx[2]) { [sn, an] = nx; k = 0; }   // (only the last word of the ayah before)
      if (!out.has(sn + ':' + an)) out.set(sn + ':' + an, { sn, an, from: F.idx(sn, an, k), to: x.to, end: x.end });
    }
    return [...out.values()].map(x => ({ ...x, F }));
  }
  function seekTick() {
    if (!seek) return;
    const now = Date.now(), any = seek.said || seek.now || seek.snd;
    const w = any && now - (seek.at || 0) > 250 ? (seek.at = now, seek.where = seekWhere()) : seek.where || [];
    const key = w.length === 1 ? w[0].sn + ':' + w[0].an : '';
    if (key !== (seek.sure && seek.sure.key)) { seek.sure = key ? { key, t: now } : null; seekShow(); }
    if (seek.up) {                                           // let go: the last words are still on their way
      const wait = now - seek.up;
      if (wait < 700 || (!w.length && wait < 2600) || (w.length !== 1 && wait < 1600)) return;
      return seekDone(w);
    }
    if (seek.latch && seek.sure && now - seek.sure.t > 700) return seekDone(w);
    if (now - seek.t > (seek.latch ? 25000 : 90000)) seekDone(w);
  }
  function seekDone(w) {
    const heard = seekText() || seek.snd || '';
    addLog({ heard, result: `microphone button → ${w.length ? w.map(x => x.sn + ':' + x.an).join(', ') : 'no ayah found'}` });
    seekEnd();
    if (!w.length) return toastNote(heard ? 'I could not tell which ayah that is. Hold the microphone and recite a few more words.' : 'I didn\'t hear anything. Hold the microphone, recite an ayah, then let go.');
    // the same words (or nearly) elsewhere: he chooses, each place with the ayah before and after it
    let like = [], one = w.length === 1 ? w[0] : null;
    if (one) { const F = one.F, e = one.to >= one.from && one.to - one.from < 40 ? one.to : one.from; like = F.alike(one.from, e).map(x => ({ sn: F.words[x.from][0], an: F.words[x.from][1] })); }
    const all = new Map(); for (const x of [...w, ...like]) { const k = x.sn + ':' + x.an; if (!all.has(k)) all.set(k, x); }
    // how much of it he has said already: the test goes on after that
    const F = w[0].F, first = F.idx(w[0].sn, w[0].an), said = Math.max(0, Math.min(60, (w[0].end || w[0].to) + 1 - first));
    if (all.size === 1) return openAyah(w[0].sn, w[0].an, said);
    pickSaid = said;
    showPick([...all.values()].slice(0, 60), one).catch(() => { if (one) openAyah(one.sn, one.an, said); else toastNote('Could not load the ayat. Check your connection and try again.'); });
  }
  /** the mutashabihat of what he recited, one card for each place: the ayah before, the ayah, the ayah after. The one he
   *  recited comes first when it is clear (one); the rest in the order of the mushaf */
  async function showPick(list, one) {
    const id = x => idOf(x.sn, x.an); list.sort((a, b) => (b === one) - (a === one) || id(a) - id(b));
    const su = {}; await Promise.all([...new Set(list.map(x => x.sn))].map(async sn => { su[sn] = await loadSurah(sn); }));
    if (seek) return;
    const dress = t => t.replace(/[\u0656\u0657\u065E]/g, c => TANWEEN[c]), say = a => `<bdi>${esc(a.d.map(dress).join(' '))}</bdi> <span class="n">${a.an}</span>`;
    const side = (a, t) => `<div class="pk-s"><small>${t}</small>${a ? `<div class="pk-t">${say(a)}</div>` : `<div class="pk-e">${t === 'Before' ? 'The surah begins here' : 'The surah ends here'}</div>`}</div>`;
    $('pickT').textContent = one ? 'Mutashabihat of this ayah' : `These words are in ${list.length} places`;
    $('pickS').textContent = 'Tap the one you want to open.';
    $('pickList').innerHTML = list.map(x => {
      const A = su[x.sn], a = A[x.an - 1], pg = DIV.page.findIndex(r => id(x) >= r[0] && id(x) <= r[1]) + 1;
      return `<button class="pk${x === one ? ' me' : ''}" data-a="${x.sn}:${x.an}"><div class="pk-h"><b>${esc(refName(x.sn, x.an))}</b><span>Safha ${pg}</span>${x === one ? '<em>What you recited</em>' : ''}</div>${side(A[x.an - 2], 'Before')}<div class="pk-a">${say(a)}</div>${side(A[x.an], 'After')}</button>`;
    }).join('');
    $('pickDlg').showModal(); $('pickList').scrollTop = 0;
  }
  /** an open test at the end of the pages loaded: the next ten, the same test */
  async function runOn() {
    const id = run.r[1] + 1, carry = run.carry.concat(recited()); if (id > 6236 || AP.busy) return render();
    AP.busy = true; try { await startRun(...sa(id), 0, carry); } finally { AP.busy = false; }
  }
  function seekShow() {
    if (!seek) return; const w = seek.where || [];
    $('seekBox').hidden = false;
    $('seekTitle').innerHTML = w.length === 1 ? `Found <b>${esc(refName(w[0].sn, w[0].an))}</b>${seek.latch || seek.up ? '' : ' — let go to open it'}`
      : seek.up ? 'Looking for the ayah…' : seek.latch ? 'Listening. Recite any ayah…' : 'Recite any ayah, then let go…';
    $('seekHeard').textContent = (seekText() || seek.snd || '').split(/\s+/).slice(-10).join(' ');
  }
  /** the ayah found (or its card tapped): it opens, and a new test begins there by itself — he just recites on, until Finish */
  async function openAyah(sn, an, said) {
    $('seekBox').hidden = true;
    const old = mode === 'mic' && !kept && W.some(w => w.st !== 'p') ? keepResult() : '';
    const name = `<b>${esc(refName(sn, an))}</b>`;
    if (mode === 'self') await goTo(sn, an, 0); else if (!await startRun(sn, an, said || 0)) return;
    found = S.findIndex(x => x.sn === sn && x.an === an); if (mode === 'self') pos = 0;
    render();
    if (mode === 'self') note(`${name} is open.`);
    else if (listening) toastNote(`${old}${name} is open and your test has started. Recite on, and tap <b>Finish</b> when you are done.`);
  }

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
    alT: ['Allah thick', 'the ل is heavy: a fatha or a damma comes before it'], alt: ['Allah thin', 'the ل is light: a kasra comes before it'],
  };
  const secs = x => x.toFixed(1) + ' s';
  function hukmSay(h) {
    const [name, ask] = HUKM[h.kind];
    if (h.kind === 'wqf') return { name, what: 'the last haraka was said before the stop', ask };
    if (h.kind === 'alT' || h.kind === 'alt') return { name, what: h.kind === 'alT' ? 'you said it thin' : 'you said it thick', ask };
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
    render(); cardPlace(h.wi); say(h.wi, false, true);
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
      if (earsWere !== 'none') { earsWere = 'none'; addLog({ heard: '', result: `Quran model not answering (${ev.error}) — Google listens meanwhile` }); }
      return;
    }
    if (!ev.ok && earsWere !== 'phone') { earsWere = 'phone'; addLog({ heard: '', result: `Mac server not answering (${ev.error}) — the phone's own model for now` }); $('serverState').textContent = '— not answering'; }
  };
  // ---------- his own lehja: what he says is right when he was stopped ("I said it right") ----------
  // The sound he says is accepted in that word at once, and everywhere once he has said so in two different words —
  // the model was trained on qaris, who all say the letters alike; his accent isn't a mistake.
  const lehjaAll = () => lsGet('tasmi.lehja', []);
  function lehjaSet() {
    const L = lehjaAll(), words = {}, out = new Set(L.map(x => x.here));
    for (const x of L) (words[x.any] = words[x.any] || new Set()).add(x.here);
    for (const [any, w] of Object.entries(words)) if (w.size >= 2) out.add(any);
    return out;
  }
  function learn(i, subs) {
    if (!subs || !subs.length) return '';
    const L = lehjaAll(), nu = subs.filter(x => !L.some(y => y.here === x.here)), before = lehjaSet();
    lsSet('tasmi.lehja', L.concat(nu.map(x => ({ any: x.any, here: x.here, word: wordName(i) }))).slice(-200));
    const wide = [...lehjaSet()].filter(x => !before.has(x) && !x.includes(' ')); qt = null; showLehja();
    addLog({ heard: '', result: `lehja learned: ${nu.map(x => x.any).join(', ')} in ${wordName(i)}${wide.length ? ' — from now on in every word' : ''}` });
    return `Noted — your way of saying <b>${wordName(i)}</b> counts as right from now on${wide.length ? ', and the same sound in every word' : ''}.`;
  }
  function showLehja() {
    const w = [...new Set(lehjaAll().map(x => x.word))];
    $('lehja').hidden = !w.length; $('lehjaTxt').innerHTML = `My lehja — learned from ${w.length} word${w.length === 1 ? '' : 's'}: <bdi class="ar">${w.slice(-6).map(esc).join('، ')}</bdi>`;
  }
  function quranStop(st, modelText, ph, r) {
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
    // corrected already, and he went on after it: it stays marked, he isn't stopped for it again (nor a third time for a
    // word that is heard the same way however he says it)
    const w = W[st.wi];
    if ((w.st === 'wr' || w.st === 'ms') && (st.kind === 'ms' || w.tries >= 2)) {
      // a longer skip he didn't go back to: to where he is now, in one step (not a stop at each word left out)
      let a = st.wi + 1, b = a; const ok = i => r && r.status[i] === 'ok' && !(r.edge || []).includes(i);
      if (st.kind === 'ms') { while (b < passage.length && !ok(b)) b++; if (b < passage.length) { for (; a < b; a++) { qt.accept(a); mark(a, 'ms', ''); } while (ok(a)) { qt.accept(a); mark(a, 'ok'); a++; } } }
      qt.accept(st.wi); pos = Math.max(pos, a); if (a > st.wi + 1) hideStop();
      addLog({ heard: modelText, result: `${wordName(st.wi)} stays marked — not stopped again${a > st.wi + 1 ? `, on to ${wordName(Math.min(a, passage.length - 1))}` : ''}` });
      return render();
    }
    const g = st.kind !== 'ms' || st.away ? { said: 'unknown' } : Recite.confirm(T, st.wi, google);
    if (g.said === 'said') {
      qt.accept(st.wi); mark(st.wi, 'ok'); pos = Math.max(pos, st.wi + 1);
      addLog({ heard: modelText, note: 'Google heard: ' + (googleDone + ' ' + googleNow).trim().split(/\s+/).slice(-12).join(' '), result: `Quran model: ${st.kind === 'ms' ? 'skipped' : 'wrong'} ${wordName(st.wi)}${st.heard ? ' (heard ' + st.heard + ')' : ''} — Google heard it right, not stopped` });
      return render();
    }
    qt.forget(st.wi);
    if (ph) loadFinder();
    const m = st.away ? $('mutaOn').checked ? st.away : null : ph ? mutashabih(st.wi, st.kind === 'ms' ? '' : st.said || st.heard, ph) : null;
    // (not over a longer skip: he is called back to that)
    // what he read right after it counts: his place moves on to there, the mistake stays marked (he can go back to it)
    let to = st.wi, gap = [];
    if (r && r.status) for (let i = st.wi + 1, miss = 0; i < passage.length && miss <= 3; i++) {
      if (r.status[i] === 'ok' && !(r.edge || []).includes(i)) { to = i + 1; miss = 0; } else { miss++; }
    }
    for (let i = st.wi + 1; i < to; i++) if (r.status[i] !== 'ok') gap.push(i);
    correct({ a: pos, frontier: st.wi }, { stop: st.wi, kind: st.kind, heard: st.heard, subs: st.subs, to, gap }, modelText);
    if (m) showMuta(st.wi, m).catch(() => {});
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
    const to = d.to || d.stop;
    for (let i = d.stop + 1; i < to; i++) { if (qt) qt.accept(i); if ((d.gap || []).includes(i)) mark(i, 'ms', ''); else mark(i, 'ok'); }
    pos = to; heardFinal = ''; interim = ''; live = null; dropN = 0;
    // (what he recites on while the word is being said, the microphone off, isn't "skipped")
    if (d.to != null) hkGap = { pos, heard: lastWindowAt, t1: 0, n: 0 };
    addLog({ heard: text, at: `${res.a + 1}–${res.frontier + 1}`, result: (d.kind === 'ms' ? 'skipped ' : d.kind === 'mk' ? 'makharij ' : 'wrong ') + wordName(d.stop) + (d.heard ? ` (heard ${d.heard})` : '') });
    stop = { i: d.stop, kind: d.kind, heard: d.heard, subs: d.subs };
    $('stopCard').className = 'show';
    document.body.classList.add('stopped');
    $('scTitle').textContent = (d.kind === 'ms' ? 'You skipped' : d.kind === 'mk' ? 'Makharij' : 'Mistake') + ' · ayah ' + refOf(d.stop);
    $('scWord').textContent = wordName(d.stop);
    $('scWhy').innerHTML = d.kind === 'ms' ? 'This word was left out.' : d.kind === 'mk' ? `Heard as: <bdi class="ar">${esc(d.heard)}</bdi> — the word is right, mind the letters` : d.heard ? `You said: <bdi class="ar">${esc(d.heard)}</bdi>` : '';
    $('scRight').style.display = d.kind === 'ms' ? 'none' : '';
    render();
    cardPlace(d.stop);
    say(d.stop);
  }
  /** a phone: the card never over the word itself */
  function cardPlace(i) {
    const b = $('mushaf').getBoundingClientRect(), y = spans[i] ? spans[i].getBoundingClientRect() : b;
    document.body.classList.toggle('cardtop', (y.top + y.bottom) / 2 > (b.top + b.bottom) / 2);
  }
  function hideStop() { $('stopCard').className = ''; $('scMuta').hidden = true; document.body.classList.remove('stopped'); stop = null; }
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
      if (url.then) url.then(u => { if (my === sayToken) u ? play(u) : robot(); }, () => { if (my === sayToken) robot(); });   // (from the Mac mini)
      else play(url);
      return;
    }
    robot();
    function play(url) {
      const a = new Audio(url); say.a = a;
      let done = false; const fin = () => { if (!done) { done = true; setTimeout(resume, 400); } };
      const fallback = () => { if (!done) { done = true; robot(); } };       // not in his recordings: the phone's voice
      a.onended = () => { fin(); if (/^blob:/.test(url)) URL.revokeObjectURL(url); }; a.onerror = fallback; setTimeout(fin, 7000);
      a.play().catch(fallback);
    }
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
      const f = st === 'p' && found === passage[i][0];         // (opened with the microphone button: marked, and masked like the rest)
      if (st === 'p' && !f && run && i < run.a) st = 'cx';           // (before the test began)
      // (opened with the microphone button: seen even when masked)
      if (W[i].st === 'ok') ok++; if (W[i].everWrong) wrong++; if (W[i].st === 'fixed') fixed++;   // a fixed mistake still counts as a mistake
      const c = 'w ' + st + (f ? ' found' : '') + (i === reach && (listening || mode === 'self') ? ' cur' : '') + (hkOf(i).length && st !== 'wr' && st !== 'ms' ? ' hk' : '');
      if (spans[i] && spans[i]._c !== c) { spans[i].className = c; spans[i]._c = c; }
    }
    // the sheet he is on (or the mistake is on) — unless he has just turned one by hand
    const eye = stop ? stop.i : Math.min(reach, spans.length - 1);
    if (Date.now() - picked > (listening ? 4000 : 1e9)) showSheet(sheetOf[eye]);
    const pct = W.length ? Math.round(100 * Math.min(reach, W.length) / W.length) : 0;
    const hk = W.reduce((n, _, i) => n + hkOf(i).length, 0);
    const ayat = run && pos > run.a && passage.length ? passage[Math.min(pos, passage.length) - 1][0] - passage[run.a][0] + 1 + new Set(run.carry.map(x => x.ref)).size : 0;
    if (run) for (const { w } of run.carry) { if (w.st === 'ok') ok++; if (w.everWrong) wrong++; if (w.st === 'fixed') fixed++; }
    $('stats').innerHTML = `<span>${run ? `Ayat <b>${ayat}</b>` : `Progress <b>${pct}%</b>`}</span><span>Correct <b>${ok}</b></span><span>Mistakes <b>${wrong}</b></span><span>Fixed <b>${fixed}</b></span>${hkSeen ? `<span>Ahkam right <b>${hkSeen - hk}/${hkSeen}</b></span>` : ''}`;
    $('prog').firstElementChild.style.width = run ? '0' : pct + '%';
    $('mushaf').classList.toggle('hide', $('hideT').checked);
    $('seekBtn').hidden = !seekable(); $('seekBtn').classList.toggle('on', !!seek);
    if (listening && quranLive() && decided) $('heard').innerHTML = `<span>${decided}</span>`;
    else $('heard').textContent = listening && quranLive() ? modelHeard.split(/\s+/).slice(-12).join(' ')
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
    $('status').innerHTML = mode === 'self' ? 'Self-check' : on ? (g ? 'Listening<span> · </span>Google' : quranLive() ? 'Listening<span> · Quran model</span>' : 'Listening') : 'Ready';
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
  // thick (mufakham) and thin (muraqqaq) ر and Allah, for every word (site/heavy.json). With the tajweed colours the thick
  // ones are blue in the text, the thin ones black
  let HV = null;
  const HVSAY = { R: ['ر thick', 'mufakham: the back of the tongue up, a full heavy sound'], r: ['ر thin', 'muraqqaq: the tongue low, a light sound'],
    A: ['Allah thick', 'the ل of Allah heavy (mufakham), because the sound before it is a fatha or a damma'], a: ['Allah thin', 'the ل of Allah light (muraqqaq), because the sound before it is a kasra'] };
  function heavyOf(i) {
    if (!HV || !passage[i]) return [];
    const [ai, k] = passage[i], a = S[ai], x = HV[a.sn - 1][a.an - 1].split(' ').find(t => parseInt(t, 10) === k);
    return x ? [...new Set(x.replace(/\d+/, ''))] : [];
  }
  const hiddenWord = i => $('hideT').checked && mode !== 'self' && W[i].st === 'p';
  function openWord(i) {
    const w = W[i]; if (!w || hiddenWord(i)) return;
    $('wdWord').textContent = wordName(i);
    const fine = (w.hk || []).filter(h => h.ok || h.fixed).map(h => `<p class="fine">✓ ${esc(HUKM[h.kind][0])}${h.sec != null && h.his != null && h.kind !== 'mun' ? `: yours ${secs(h.sec)}, Husain bs about ${secs(h.his)}` : h.kind === 'mun' ? ': short, as Husain bs reads it' : ''}</p>`).join('');
    const hk = hkOf(i).map(h => { const s = hukmSay(h); return `<div class="hkL"><b>${esc(s.name)}</b>${esc(s.what[0].toUpperCase() + s.what.slice(1))}. ${esc(s.ask[0].toUpperCase() + s.ask.slice(1))}.</div>`; }).join('');
    const hv = heavyOf(i).map(c => `<p class="hv ${c}"><b>${HVSAY[c][0]}</b> ${HVSAY[c][1]}.</p>`).join('');
    $('wdBody').innerHTML = (w.st === 'p' ? '' : w.st === 'ok' ? '<p>Recited correctly.</p>'
      : w.st === 'fixed' ? `<p>You got this word wrong first${w.heard ? ' (said <bdi class="ar">' + esc(w.heard) + '</bdi>)' : ''}, then fixed it.</p>`
      : w.st === 'ms' ? '<p>This word was skipped.</p>' : `<p>Mistake${w.heard ? ': you said <bdi class="ar">' + esc(w.heard) + '</bdi>' : ''}.</p>`) + hk + fine + hv;
    $('wdHear').onclick = () => say(i, true);
    $('wdOk').onclick = () => { W[i] = { st: 'ok', everWrong: false, heard: '' }; $('wordDlg').close(); render(); };
    $('wdOk').style.display = (w.st === 'ok' && !hk) || w.st === 'p' ? 'none' : '';
    $('wordDlg').showModal();
  }
  /** the words this result is about: the whole part — of an open test, those from where it began to where he is */
  function recited() {
    const out = []; for (let i = run ? run.a || 0 : 0; i < (run ? Math.min(pos + (W[pos] && W[pos].everWrong ? 1 : 0), W.length) : W.length); i++) out.push({ w: W[i], ref: refOf(i), name: wordName(i), hk: hkOf(i) });
    return out;
  }
  function finish() {
    stopListening();
    hideStop(); $('hkNote').className = '';
    const R = (run ? run.carry : []).concat(recited()), c = { ok: 0, fixed: 0 }; R.forEach(({ w }) => { if (w.st in c) c[w.st]++; });
    if (run && !R.length) return toastNote('Nothing recited yet in this test.');
    const mistakes = R.filter(x => x.w.everWrong).length, unread = R.filter(x => x.w.st === 'p').length, seen = R.reduce((n, x) => n + (x.w.hk || []).length, 0);
    $('sRange').textContent = run ? `From ${refName(run.sn, run.an)} to ${R[R.length - 1].ref}` : unitLabel;
    $('sBig').innerHTML = `<div><b>${c.ok}</b>Correct</div><div><b>${mistakes}</b>Mistakes</div><div><b>${c.fixed}</b>Fixed</div><div><b>${run ? new Set(R.map(x => x.ref)).size : unread}</b>${run ? 'Ayat' : 'Not read'}</div>`;
    const byAyah = new Map(), hkBy = new Map(), put = (m, a, t) => { if (!m.has(a)) m.set(a, []); m.get(a).push(t); };
    for (const { w, ref, name, hk } of R) {
      if (w.everWrong) put(byAyah, ref, `<div class="rvW"><span class="qw">${esc(name)}</span> <small>${w.mk ? 'makharij (letters)' + (w.st === 'fixed' ? ', fixed' : '') : w.st === 'fixed' ? 'fixed after correction' : w.st === 'ms' ? 'skipped' : 'mistake'}${w.heard ? ' (said <bdi class="ar">' + esc(w.heard) + '</bdi>)' : ''}</small></div>`);
      for (const h of hk) { const x = hukmSay(h); put(hkBy, ref, `<div class="rvW"><span class="qw">${esc(name)}</span> <small>${esc(x.name)}: ${esc(x.what)}</small></div>`); }
    }
    const list = m => [...m].map(([a, l]) => `<div class="rvA"><b>Ayah ${a}</b><div>${l.join('')}</div></div>`).join('');
    $('sRev').innerHTML = (byAyah.size ? '<h3>Revise</h3>' + list(byAyah) : `<b>${unread < R.length ? 'MashaAllah — no mistakes.' : 'Nothing recited yet.'}</b>`)
      + (seen ? `<h3>Ahkam — ${hkBy.size ? 'against Husain bs\'s reading' : `all ${seen} like Husain bs`}</h3>` + list(hkBy) : '');
    keepResult();
    $('sumDlg').showModal();
  }
  /** this part's result, kept in "Past tasmi sessions" → a line about it */
  function keepResult() {
    kept = true;
    const R = (run ? run.carry : []).concat(recited()), ok = R.filter(x => x.w.st === 'ok').length, m = R.filter(x => x.w.everWrong).length, hist = lsGet('emuhaffiz.hist', []);
    hist.unshift({ d: new Date().toISOString().slice(0, 16).replace('T', ' '), label: run ? unitLabel.split(' · ')[0] : unitLabel, ok, m });
    lsSet('emuhaffiz.hist', hist.slice(0, 40)); showHist();
    return `<b>${esc(unitLabel.split(' · ')[0])}</b>: ${m ? m + (m > 1 ? ' mistakes' : ' mistake') : 'no mistakes'}. `;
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
    if (seek) seekEnd();
    if (listening || wantListen) stopListening(); else startListening();
  });
  $('hintBtn').addEventListener('click', () => {
    if (mode === 'self') { if (selfPtr < W.length) { selfPtr++; render(); } return; }
    let i = pos; while (hints.has(i) && i < W.length) i++;
    if (i < W.length) { hints.add(i); render(); }
  });
  // hold = listen while it is held; a short tap (or the browser's question for the microphone) = until found, or tapped again
  let held = false;
  const seekDown = () => { if (seek) return seekEnd(); held = true; seekStart(); };
  const seekUp = () => { if (!held) return; held = false; if (!seek) return; if (Date.now() - seek.t < 450 || (seek.ask && !seek.said && !seek.now && !seek.snd)) { seek.latch = true; seek.t = Date.now(); } else seek.up = Date.now(); seekShow(); };
  $('seekBtn').addEventListener('pointerdown', e => { if (e.button) return; e.preventDefault(); $('seekBtn').focus({ preventScroll: true }); try { $('seekBtn').setPointerCapture(e.pointerId); } catch (x) {} seekDown(); });
  ['pointerup', 'pointercancel'].forEach(t => $('seekBtn').addEventListener(t, seekUp));
  $('seekBtn').addEventListener('contextmenu', e => e.preventDefault());
  $('seekBtn').addEventListener('keydown', e => { if (e.key !== ' ' && e.key !== 'Enter') return; e.preventDefault(); if (!e.repeat) seekDown(); });
  $('seekBtn').addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); seekUp(); } });
  $('seekBtn').addEventListener('blur', seekUp);
  $('pickList').addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b) { $('pickDlg').close(); openAyah(...b.dataset.a.split(':').map(Number), pickSaid); } });
  $('seekX').addEventListener('click', () => { if (seek) seekEnd(); $('seekBox').hidden = true; });
  $('doneBtn').addEventListener('click', finish);
  $('scGo').addEventListener('click', () => { hideStop(); if (!wantListen && mode === 'mic') startListening(); });
  $('scAgain').addEventListener('click', () => { if (stop) say(stop.i, true, stop.kind === 'hk'); });
  $('scRight').addEventListener('click', () => {
    if (!stop) return;
    if (stop.kind === 'hk') { W[stop.i] = { ...W[stop.i], hk: (W[stop.i].hk || []).map(h => ({ ...h, ok: true })) }; hideStop(); return render(); }
    const said = learn(stop.i, stop.subs);
    W[stop.i] = { st: 'ok', everWrong: false, heard: '' }; pos = Math.max(pos, stop.i + 1); hideStop(); render(); if (said) toastNote(said);
  });
  $('mushaf').addEventListener('click', e => {
    const sp = e.target.closest('.w'); if (!sp) return;
    const i = +sp.dataset.i;
    if (mode === 'self') { if (i < selfPtr) { W[i] = W[i].st === 'wr' ? { st: 'ok', everWrong: false } : { st: 'wr', everWrong: true }; render(); } return; }
    openWord(i);
  });
  $('lehjaClear').addEventListener('click', () => { lsSet('tasmi.lehja', []); qt = null; showLehja(); });
  showLehja();
  $('wdClose').addEventListener('click', () => $('wordDlg').close());
  $('sClose').addEventListener('click', () => $('sumDlg').close());
  $('sAgain').addEventListener('click', () => { $('sumDlg').close(); if (run) run.carry = []; reset(); setMain(); });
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
  // on the website: the model on another computer at home (site/mac.js)
  const remote = window.TasmiRemote;
  function openServer(id) { $('setDlg').showModal(); $('serverBox').open = true; $('serverBox').scrollIntoView({ block: 'center' }); $(id).focus(); }
  function serverSaid(r, quiet) {
    if (remote && remote.hosted) { $('gWhy').hidden = !!r.ok; $('gWhy').textContent = r.ok ? '' : r.error + '.'; }
    $('serverState').textContent = r.ok ? '— connected ✓' : '— not connected'; googleBox(); status();
    $('serverErr').hidden = r.ok; $('serverErr').textContent = r.ok ? '' : r.error + '.';
    if (!r.ok) note(esc(r.error) + '.', true); else if ($('note').dataset.err) note('');
    if (!r.ok && !remote.hosted && !$('serverToken').value.trim() && !$('setDlg').open) openServer('serverToken');       // (came from the Mac mini's own address: only the token is missing)
    else if (r.ok && !quiet) toastNote('Connected to the Mac mini. Its <b>Quran model</b> listens now. Tap <b>Start tasmi</b>.');
    const why = r.ok && TasmiMac.voiceError(); if (why) note(`Husain bs's voice can't be played: ${esc(why)}. The computer's voice is used instead.`);
  }
  if (remote) {
    $('serverTest').textContent = 'Connect'; $('serverHelp').hidden = true; $('serverWeb').hidden = false;
    $('serverTest').addEventListener('click', async () => {
      stopListening(); remote.forget();
      if (!$('serverUrl').value.trim()) { $('serverState').textContent = ''; googleBox(); return; }
      $('serverState').textContent = '— connecting…'; const r = await remote.connect($('serverUrl').value, $('serverToken').value.trim());
      if (r.ok) $('setDlg').close(); serverSaid(r);
    });
    if (window.__macTried) { $('serverState').textContent = '— connecting…'; window.__macTried.then(r => serverSaid(r)); }
    // the Mac mini was off when the page opened: tried again while nobody recites
    setInterval(async () => { if ($('serverUrl').value && window.__macSaid && !remote.connected() && !listening && !wantListen && document.visibilityState === 'visible' && !$('setDlg').open) { const r = await remote.connect($('serverUrl').value, $('serverToken').value.trim()); if (r.ok) serverSaid(r); } }, 15000);
  } else $('serverTest').addEventListener('click', () => { setServer(); $('serverState').textContent = '— testing…'; try { TasmiNative.testServer(); } catch (e) {} });
  if ($('serverUrl').value) $('serverBox').open = true;
  setServer();
  $('linesOn').checked = lsGet('emuhaffiz.linesOn', true);
  // the words already marked stay marked: only the lines are laid out again
  const maskShow = () => $('maskBtn').setAttribute('aria-checked', $('hideT').checked);
  $('maskBtn').addEventListener('click', () => $('hideT').click()); $('hideT').addEventListener('change', maskShow);
  $('colourOn').checked = lsGet('emuhaffiz.colourOn', true);
  $('colourOn').addEventListener('change', () => { lsSet('emuhaffiz.colourOn', $('colourOn').checked); sheets.forEach(x => { x.dataset.font = x.dataset.font || ''; }); dress(view); });
  $('linesOn').addEventListener('change', () => { lsSet('emuhaffiz.linesOn', $('linesOn').checked); relayout(); });
  let fitT = 0; const refit = () => { clearTimeout(fitT); fitT = setTimeout(fitLines, 60); };
  addEventListener('resize', refit);
  if (window.ResizeObserver) { const o = new ResizeObserver(refit); o.observe($('mushaf')); o.observe(document.querySelector('.bar-b')); }
  if (document.fonts && document.fonts.ready) document.fonts.addEventListener('loadingdone', fitLines);
  ['hideT', 'voiceOn', 'quranOn', 'makharijOn', 'gopOn', 'ahkamOn', 'ahkamStop', 'autoPage', 'mutaOn'].forEach(id => {
    const saved = lsGet('emuhaffiz.' + id, null); if (saved !== null) $(id).checked = saved;
    $(id).addEventListener('change', () => { lsSet('emuhaffiz.' + id, $(id).checked); if (id === 'quranOn') { lastWindowAt = 0; setLive(); } if (id === 'makharijOn' || id === 'gopOn' || id === 'ahkamOn') qt = null; tie(); render(); });
  });  maskShow();

  // (the ahkam are measured on the same scores as the harakat)
  function tie() { $('ahkamOn').disabled = !$('gopOn').checked; $('ahkamStop').disabled = !ahkamOn(); }
  tie();
  $('hkNote').addEventListener('click', () => { $('hkNote').className = ''; openWord(+$('hkNote').dataset.i); });
  $('surah').addEventListener('change', () => { $('from').value = 1; $('ayah').value = 1; $('to').value = SURAHS[+$('surah').value - 1][3]; build(); });
  ['unit', 'page', 'para', 'ruba', 'nisf', 'ayah', 'from', 'to'].forEach(id => $(id).addEventListener('change', build));
  // (the microphone stays on: turning the page isn't stopping)
  // (a part of several pages: first its own next page)
  const turn = d => {
    if (view + d >= 0 && view + d < sheets.length) { picked = Date.now(); return showSheet(view + d); }
    return step(d, listening && mode === 'mic');
  };
  $('unitDesc').addEventListener('click', () => $('goDlg').showModal());
  $('setBtn').addEventListener('click', () => $('setDlg').showModal());
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); }));
  // a phone: a swipe turns the page, as in a mushaf (the next page comes from the left)
  let x0 = null; $('mushaf').addEventListener('touchstart', e => { x0 = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  $('mushaf').addEventListener('touchend', e => {
    if (!x0) return; const t = e.changedTouches[0], dx = t.clientX - x0[0], dy = t.clientY - x0[1]; x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) turn(dx > 0 ? 1 : -1);
  }, { passive: true });
  $('prevU').addEventListener('click', () => turn(-1));
  $('nextU').addEventListener('click', () => turn(1));
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || document.querySelector('dialog[open]')) return;
    if (e.key === 'm' || e.key === 'M') $('hideT').click();
    if (e.key === 'ArrowLeft') turn(1); else if (e.key === 'ArrowRight') turn(-1);   // (the mushaf turns to the left)
  });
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
  function googleBox() {
    const plain = !window.isSecureContext;                   // the Mac mini's own address opened on another computer: no microphone there, ever
    $('gOnly').hidden = !plain && (!!ears_() || !/Macintosh/.test(navigator.userAgent) || navigator.maxTouchPoints > 1);
    if (remote && remote.hosted) $('gOnly').hidden = !!ears_();
    $('gWeb').hidden = plain; $('gPlain').hidden = !plain;
    if (plain) $('gSite').href = 'https://hamzakalolwala.github.io/Tasmi-AI/#mac=' + encodeURIComponent(location.origin);
  }
  Promise.resolve(window.__macTried).then(googleBox);
  const SHARE_LINE = MAC_LINE + ' -s -- --share', copyLine = (b, t) => navigator.clipboard.writeText(t).then(() => { b.textContent = 'Copied ✓'; }, () => { b.textContent = 'Could not copy'; });
  $('sCopy').addEventListener('click', () => copyLine($('sCopy'), SHARE_LINE));
  $('gConnect').addEventListener('click', () => openServer('serverUrl'));
  $('gCopy').addEventListener('click', () => copyLine($('gCopy'), MAC_LINE));

  // ---------- start ----------
  (async () => {
    try { if (window.caches) caches.delete('emuhaffiz-tajweed-v2'); } catch (e) { /* the old tajweed model's download */ }
    try { [SURAHS, DIV] = await Promise.all([getJSON('surahs.json?v=' + VER), getJSON('divisions.json?v=' + VER)]); }
    catch (e) { $('status').textContent = 'Offline'; note('Could not load the Quran text — check your internet connection, then reload the page.', true); return; }
    try { LINES = await getJSON('lines.json?v=' + VER); GL = await getJSON('glyphs.json?v=' + VER); HV = await getJSON('heavy.json?v=' + VER); } catch (e) { /* the text just runs on, without the mushaf's lines */ }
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
      get T() { return T; }, get stop() { return stop; }, get listening() { return listening; }, setPos: n => { pos = n; if (run) run.land = null; hideStop(); render(); }, hukm: l => { ahkam(l); render(); } };
  })();
})();
