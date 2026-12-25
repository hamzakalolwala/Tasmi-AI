/* Tasmi AI word engine: matches what speech recognition heard against the passage, word by word.
 * Pure functions (no DOM), so it runs in the browser and in node tests. */
(function (root) {
  'use strict';
  const HARAKAT = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;

  /** spelling-independent skeleton of an Arabic word: no harakat, one alef form, no long alef after the first letter */
  function norm(w) {
    let s = String(w).normalize('NFC').replace(HARAKAT, '')
      .replace(/[ٱأإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '')
      .replace(/[^ء-ي]/g, '');
    // a letter held long (madd: الرحيييم) or a doubled و/ي is the same word; applied to both sides, so it hides no mistake
    s = s.replace(/([وي])\1+/g, '$1').replace(/(.)\1\1+/g, '$1');
    return s.length > 1 ? s[0] + s.slice(1).replace(/ا/g, '') : s;
  }
  function lev(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      [prev, cur] = [cur, prev];
    }
    return prev[n];
  }
  // 2-letter words: only a sounds-alike letter may differ (ق/ك, ع/ا stay strict: قل/كل, عن/إن are real mistakes)
  const SOUND = ['سصث', 'تط', 'دضظذ', 'ذزظ', 'حه'];
  /** close enough to be the same word (speech recognition spells freely) */
  const sameCache = new Map();
  function same(h, e) {
    const key = h + '|' + e; let v = sameCache.get(key);
    if (v === undefined) { v = same0(h, e); if (sameCache.size > 50000) sameCache.clear(); sameCache.set(key, v); }
    return v;
  }
  /** how a word sounds, roughly: letters a recogniser confuses in recitation become one letter (ص/س, ض/د/ظ, ط/ت,
   *  ث/س, ذ/ز, ح/ه), and hamza / ع / long vowels inside the word are dropped (الصابئين heard as السابعين) */
  const SOUND_MAP = { 'ص': 'س', 'ث': 'س', 'ض': 'د', 'ظ': 'د', 'ط': 'ت', 'ذ': 'ز', 'ح': 'ه' };
  const sound = w => w[0] + w.slice(1).replace(/[صثضظطذح]/g, c => SOUND_MAP[c]).replace(/[اءعيى]/g, '').replace(/(.)\1+/g, '$1');
  /** the same word said with sound-alike letters (والسابعين for والصابئين) — for the Quran model this is a makharij
   *  slip; for Google (which writes dictionary words) just a spelling difference. Words of 6+ letters, exactly. */
  function sameSound(h, e) {
    if (!h || !e || Math.max(h.length, e.length) < 6) return false;
    const hs = sound(h); return hs.length >= 4 && hs === sound(e);
  }
  /** the same word by spelling alone (no sound-alike letters) */
  function sameSpelling(h, e) {
    if (!h || !e) return false;
    if (h === e) return true;
    const L = Math.max(h.length, e.length);
    if (L <= 2) return same(h, e);
    return lev(h, e) <= (L >= 10 ? 2 : 1);
  }
  function same0(h, e) {
    if (!h || !e) return false;
    if (h === e) return true;
    const L = Math.max(h.length, e.length);
    if (L <= 2) return L === 2 && h.length === 2 && e.length === 2 && lev(h, e) === 1 && SOUND.some(g => [...h].every((c, i) => c === e[i] || (g.includes(c) && g.includes(e[i]))));
    // hamza, ة/ه and long alef are already normalised away, so a real difference is a different word:
    // allow one slipped letter (two only in very long words) — يعلمون for يعملون is a mistake
    if (lev(h, e) <= (L >= 10 ? 2 : 1)) return true;
    return sameSound(h, e);
  }
  const DIG = { 1: 'واحد', 2: 'اثنين', 3: 'ثلاثة', 4: 'أربعة', 5: 'خمسة', 6: 'ستة', 7: 'سبعة', 8: 'ثمانية', 9: 'تسعة', 10: 'عشرة', 30: 'ثلاثين', 40: 'أربعين', 50: 'خمسين', 60: 'ستين', 70: 'سبعين', 100: 'مائة', 200: 'مائتين', 1000: 'ألف', 2000: 'ألفين' };
  const FILLER = /^(آ+|ا{2,}|ام{3,}|م{3,}|ء+|[آا]ه+)$/;   // on the raw word: آآ اممم ممم اه — not مم (86:5) or امم (أمم)
  /** heard text → words: digits as number words, fillers (آآ، امم) dropped, a lone و/ف/ب joined to the next word */
  function prep(text) {
    let r = String(text || '').trim().split(/\s+/)
      .map(w => w.replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660)).map(w => /^\d+$/.test(w) ? (DIG[+w] || w) : w)
      .filter(w => norm(w) && !FILLER.test(w.replace(HARAKAT, '')));
    const out = [];
    for (let i = 0; i < r.length; i++) { if (/^[وفب]$/.test(r[i].replace(HARAKAT, '')) && r[i + 1]) { out.push(r[i] + r[i + 1]); i++; } else out.push(r[i]); }
    return out;
  }
  const words = text => prep(text).map(norm);

  // surahs whose first word is a group of separate letters (الم، طه، يس...): read as letter names, recognised freely
  const MUQ = new Set([2, 3, 7, 10, 11, 12, 13, 14, 15, 19, 20, 26, 27, 28, 29, 30, 31, 32, 36, 38, 40, 41, 42, 43, 44, 45, 46, 50, 68]);

  /** S: ayat [{d:[display], i:[key | [keys]], sn, an}], passage: [[ai, k], ...] → one token per spoken word */
  function tokens(S, passage) {
    const out = [];
    passage.forEach(([ai, k], wi) => {
      const a = S[ai], key = a.i[k];
      const free = k === 0 && ((a.an === 1 && MUQ.has(a.sn)) || (a.sn === 42 && a.an === 2));
      for (const part of Array.isArray(key) ? key : [key]) out.push({ k: norm(part), r: part, wi, free });
    });
    // each token joined with the one before it: a recogniser may write two words as one (وماأدراك)
    out.forEach((t, j) => { if (j) t.k2 = norm(out[j - 1].r + t.r); });
    return out;
  }
  /** global alignment of heard words H against expected tokens E (trailing E free: not recited yet) */
  function align(H, E) {
    const N = H.length, K = E.length, W = K + 1;
    const dp = new Float32Array((N + 1) * W), bk = new Int8Array((N + 1) * W);
    const two = (i, j) => j >= 2 && !E[j - 1].free && !E[j - 2].free && H[i - 1].length >= 4 && !same(H[i - 1], E[j - 1].k) && !same(H[i - 1], E[j - 2].k) && E[j - 1].k2 && same(H[i - 1], E[j - 1].k2);
    const skip = j => (E[j - 1].free ? 0 : 1);
    for (let j = 1; j <= K; j++) { dp[j] = dp[j - 1] - skip(j); bk[j] = 2; }
    for (let i = 1; i <= N; i++) {
      dp[i * W] = -0.7 * i; bk[i * W] = 3;
      for (let j = 1; j <= K; j++) {
        const m = same(H[i - 1], E[j - 1].k) ? 2 : E[j - 1].free ? -0.3 : -1;
        const d = dp[(i - 1) * W + j - 1] + m, l = dp[i * W + j - 1] - skip(j), u = dp[(i - 1) * W + j] - 0.7;
        let b = 1, v = d; if (l > v) { v = l; b = 2; } if (u > v) { v = u; b = 3; }
        if (two(i, j)) { const t = dp[(i - 1) * W + j - 2] + 3.5; if (t > v) { v = t; b = 4; } }
        dp[i * W + j] = v; bk[i * W + j] = b;
      }
    }
    let j = 0, best = -1e9;
    for (let k = 0; k <= K; k++) if (dp[N * W + k] > best) { best = dp[N * W + k]; j = k; }
    const ops = []; let i = N;
    while (i > 0 || j > 0) {
      const b = bk[i * W + j];
      if (b === 1) { ops.push({ t: same(H[i - 1], E[j - 1].k) || E[j - 1].free ? 'ok' : 'wr', h: i - 1, e: j - 1 }); i--; j--; }
      else if (b === 4) { ops.push({ t: 'ok', h: i - 1, e: j - 1 }); ops.push({ t: 'ok', h: i - 1, e: j - 2 }); i--; j -= 2; }
      else if (b === 2) { ops.push({ t: E[j - 1].free ? 'ok' : 'ms', e: j - 1 }); j--; }
      else { ops.push({ t: 'x', h: i - 1 }); i--; }
    }
    return { ops: ops.reverse(), score: best };
  }

  /** Where in the passage was this heard and how did each word go?
   *  pos: display word the reciter should be at. A recitation may start a few words back (repeating, or starting
   *  the ayah again after a correction) — never ahead, so a skipped word is judged as missing. */
  /** the reciter said 2–5 words twice in a row ("…فلا تقهر فلا تقهر"): keep one copy, unless the passage itself repeats them */
  function dropRepeats(T, H, raw) {
    const keep = H.map(() => true); let ET = null;
    for (let k = 5; k >= 2; k--) for (let i = k; i + k <= H.length; i++) {
      let eq = true; for (let x = 0; x < k; x++) if (!keep[i + x] || !keep[i - k + x] || H[i - k + x] !== H[i + x]) { eq = false; break; }
      if (!eq) continue;
      const g = H.slice(i, i + k).join(' '); ET = ET || ' ' + T.map(t => t.k).join(' ') + ' ';
      if (!ET.includes(' ' + g + ' ' + g + ' ')) for (let x = 0; x < k; x++) keep[i + x] = false;
    }
    const idx = H.map((_, i) => i).filter(i => keep[i]);            // where each kept word was in what was heard
    return keep.includes(false) ? { H: H.filter((_, i) => keep[i]), raw: raw.filter((_, i) => keep[i]), idx } : { H, raw, idx };
  }

  function assess(T, passage, pos, heardRaw) {
    let H = Array.isArray(heardRaw) ? heardRaw : words(heardRaw);
    let raw = Array.isArray(heardRaw) ? heardRaw : prep(heardRaw);
    if (!H.length) return null;
    let idx; ({ H, raw, idx } = dropRepeats(T, H, raw));
    const tokAt = wi => T.findIndex(t => t.wi >= wi);
    pos = Math.max(0, Math.min(pos, passage.length));
    if (pos >= passage.length) return { a: pos, frontier: pos - 1, status: {}, trail: raw, score: -H.length, matched: 0, H, raw };
    const ai = passage[pos][0];
    let s = pos; while (s > 0 && passage[s - 1][0] === ai && pos - s < 25) s--;
    const back = Math.max(6, pos - s);
    let best = null;
    for (let a = pos; a >= Math.max(0, pos - back); a--) {
      const t0 = tokAt(a), E = T.slice(t0, t0 + Math.ceil(H.length * 1.6) + 12);
      const r = align(H, E);
      const sc = r.score - 0.05 * (pos - a);
      if (!best || sc > best.sc) best = { a, t0, E, r, sc };
    }
    const { a, t0, E, r } = best;
    const tokSt = {}, heardAt = {}, hOfTok = {};
    let lastOk = -1;
    for (const o of r.ops) if (o.e != null) { tokSt[o.e] = o.t; if (o.h != null) { heardAt[o.e] = raw[o.h]; hOfTok[o.e] = idx[o.h]; } if (o.t === 'ok' || o.t === 'wr') lastOk = Math.max(lastOk, o.e); }
    // per display word: ok if all its spoken words are ok
    const status = {}, heard = {}, hOf = {}; let frontier = a - 1, matched = 0;
    for (let e = 0; e <= lastOk; e++) {
      const wi = E[e].wi, st = tokSt[e];
      if (st === 'ok' && !E[e].free) matched++;
      if (st === 'ok' || st === 'wr') frontier = Math.max(frontier, wi);
      const prev = status[wi];
      status[wi] = !prev ? st : prev === 'ok' ? st : prev === 'ms' && st === 'ok' ? 'wr' : prev;
      if (heardAt[e]) heard[wi] = (heard[wi] ? heard[wi] + ' ' : '') + heardAt[e];
      if (hOfTok[e] != null) hOf[wi] = Math.max(hOf[wi] ?? -1, hOfTok[e]);   // the last heard word that matched it
    }
    // heard words after the last matched word (a wrong word at the end, or a repeat)
    const lastOp = r.ops.map(o => o.t !== 'x' && o.t !== 'ms').lastIndexOf(true);
    const trail = r.ops.slice(lastOp + 1).filter(o => o.t === 'x').map(o => ({ k: H[o.h], raw: raw[o.h] }));
    return { a, pos, frontier, status, heard, hOf, trail, score: r.score, matched, H, raw, E, t0 };
  }

  /** What does the muhaffiz do?  final: the recogniser has settled this phrase.
   *  {stop: wi, kind: 'wr'|'ms', heard} to correct the reciter, or {commit: nextPos} to move on, or {none: true}. */
  /** opts.softStart: the phrase began just after the microphone was off for a moment (a restart), so a missing
   *  first word may simply not have been recorded — not a skip, if the words after it are right */
  function decide(res, passage, T, final, opts) {
    if (!res) return { none: true };
    let soft = null;
    const { a, frontier, status } = res, from = Math.max(a, res.pos != null ? res.pos : a);
    // words before pos were already judged: going back over them (repeating, restarting the ayah) never stops on them
    for (let wi = from; wi <= frontier; wi++) {
      const st = status[wi];
      if (st !== 'wr' && st !== 'ms') continue;
      if (opts && opts.vetoed && opts.vetoed.has(wi)) continue;      // the Quran model heard this word said right
      // up to 2 words missing at the very start of the phrase, the next word heard right: lost in the gap
      if (opts && opts.softStart && st === 'ms' && wi <= from + 1 && (wi === from || status[from] === 'ms' || soft === from)
          && (status[wi + 1] === 'ok' || (wi === from && status[wi + 1] === 'ms' && status[wi + 2] === 'ok'))) { soft = soft == null ? wi : soft; continue; }
      // while words are still coming in, only stop once three later words were heard correctly after it
      // (Chrome rewrites its guesses), and leave a skipped 1–2 letter word (في، ما، من) to the final result
      if (!final) { let okAfter = 0; for (let x = wi + 1; x <= frontier; x++) if (status[x] === 'ok') okAfter++; if (okAfter < 3 || (st === 'ms' && T.filter(t => t.wi === wi).every(t => t.k.length <= 2))) return { none: true }; }
      return { stop: wi, kind: st, heard: res.heard[wi] || '' };
    }
    if (final && res.trail.length && frontier + 1 < passage.length && frontier >= a && frontier + 1 >= from) {
      // unmatched words at the end: a wrong word — unless they repeat what was just recited
      const recent = T.filter(t => t.wi >= Math.max(0, a - 8) && t.wi <= frontier + 1).map(t => t.k);
      const nextFree = T.some(t => t.wi === frontier + 1 && t.free);
      if (!nextFree && !(opts && opts.vetoed && opts.vetoed.has(frontier + 1)) && !res.trail.some(x => recent.some(k => same(x.k, k))))
        return { stop: frontier + 1, kind: 'wr', heard: res.trail.map(x => x.raw).join(' ') };
    }
    if (final) return frontier >= a ? (soft != null ? { commit: frontier + 1, soft } : { commit: frontier + 1 }) : { none: true };
    return { none: true };
  }

  const PRE = ['بسم الله الرحمن الرحيم', 'أعوذ بالله من الشيطان الرجيم', 'صدق الله العظيم'].map(words);
  /** how many of the first heard words are basmala / isti'adha / "sadaqallahul azim" (said around a recitation) */
  function preambleLength(heardRaw) {
    const H = Array.isArray(heardRaw) ? heardRaw : words(heardRaw);
    let used = 0, progress = true;
    while (progress && used < H.length) {          // any order: isti'adha then basmala, or just one of them
      progress = false;
      for (const p of PRE) {
        let k = 0; for (const w of p) if (H[used + k] && same(H[used + k], w)) k++;
        if (k >= Math.ceil(p.length * 0.6)) { used += k; progress = true; break; }
      }
    }
    return used;
  }
  function isPreamble(heardRaw) { const n = words(heardRaw).length; const u = preambleLength(heardRaw); return u > 0 && u >= n - 1; }
  /** the heard text without a leading basmala / isti'adha (said in the same breath as the first words) */
  function withoutPreamble(text) {
    const raw = prep(text);
    const n = preambleLength(raw.map(norm));
    return n >= 3 ? raw.slice(n).join(' ') : raw.join(' ');
  }

  /** Second opinion from the Quran model: did it hear passage word `wi` in `text` (its transcript of the last seconds)?
   *  Local alignment of what it heard against the passage around wi. 'said' — wi was heard, with at least `need` of its
   *  neighbours matched around it (so the transcript really covers that place); 'not' — the neighbours were heard but
   *  not wi; 'unknown' — the transcript doesn't cover that place well enough to say. */
  function confirm(T, wi, text, need = 2) {
    // read from the end: the shortest last stretch of what it heard that settles the word. The window may also hold
    // an earlier pass over the same ayah (the reciter went back to repeat) — only the latest pass counts.
    const all = words(text);
    for (let k = all.length - 1; k >= 0; k--) {
      const r = confirmIn(T, wi, all.slice(k), need);
      if (r.said !== 'unknown') return r;
    }
    return { said: 'unknown', ctx: 0 };
  }
  function confirmIn(T, wi, H, need) {
    const lo = T.findIndex(t => t.wi >= wi - 12), hiT = T.findIndex(t => t.wi > wi + 8), E = T.slice(lo, hiT < 0 ? T.length : hiT);
    if (!H.length || !E.length) return { said: 'unknown', ctx: 0 };
    const N = H.length, K = E.length, W = K + 1, dp = new Float32Array((N + 1) * W), bk = new Int8Array((N + 1) * W);
    let best = 0, bi = 0, bj = 0;
    for (let i = 1; i <= N; i++) for (let j = 1; j <= K; j++) {
      const m = dp[(i - 1) * W + j - 1] + (same(H[i - 1], E[j - 1].k) || E[j - 1].free ? 2 : -1.5);
      const l = dp[i * W + j - 1] - (E[j - 1].free ? 0 : 1.2), u = dp[(i - 1) * W + j] - 1;
      let v = 0, b = 0; if (m > v) { v = m; b = 1; } if (l > v) { v = l; b = 2; } if (u > v) { v = u; b = 3; }
      dp[i * W + j] = v; bk[i * W + j] = b;
      if (v > best) { best = v; bi = i; bj = j; }
    }
    // walk back the best local alignment: which passage tokens were matched by a heard word
    const hit = new Set(), seen = new Set(); let i = bi, j = bj;
    while (i > 0 && j > 0 && bk[i * W + j]) {
      const b = bk[i * W + j];
      if (b === 1) { seen.add(E[j - 1].wi); if (same(H[i - 1], E[j - 1].k) || E[j - 1].free) hit.add(j - 1); i--; j--; }
      else if (b === 2) { seen.add(E[j - 1].wi); j--; } else i--;
    }
    const mine = E.map((t, k) => (t.wi === wi ? k : -1)).filter(k => k >= 0);
    const near = [...new Set(E.filter((t, k) => hit.has(k) && t.wi !== wi && Math.abs(t.wi - wi) <= 4).map(t => t.wi))];
    const before = near.filter(x => x < wi).length, after = near.filter(x => x > wi).length;
    // 'said': matched with words on both sides of it (or 2 before it when it is the last word heard, or 2 after it at
    // the very start of the passage) — one-sided matches can line a different word up by chance
    const hasBefore = E.some(t => t.wi < wi && !t.free);
    const anchored = (before >= 1 && after >= 1) || before >= 2 || (!hasBefore && after >= 2);
    if (mine.length && mine.every(k => hit.has(k)) && near.length >= need && anchored) return { said: 'said', ctx: near.length };
    // 'not': the place is covered — matched words on both sides of wi (or 2+ before it, when wi is the last word heard)
    if (seen.has(wi) && ((before >= 1 && after >= 1) || before >= 2)) return { said: 'not', ctx: near.length };
    return { said: 'unknown', ctx: near.length };
  }

  // ---------- the Quran model as the main listener: overlapping windows of what it heard ----------
  /** Line one window of heard words up against the passage around pos (local alignment ending with the last words
   *  heard) and judge passage words from pos on. The first word (if the window was cut there) and the last word (maybe
   *  still being said) count when they match, never as wrong. → {status: {wi: ok|wr|ms}, frontier, firstWi, overlap} */
  function track(T, pos, Hraw, cutStart, opts) {
    const mk = !!(opts && opts.makharij);
    const Hr = (Array.isArray(Hraw) ? Hraw : prep(Hraw)).filter(w => norm(w)), H = Hr.map(norm);
    const lo = T.findIndex(t => t.wi >= pos - 20), hiT = T.findIndex(t => t.wi > pos + 40);
    const E = T.slice(Math.max(0, lo), hiT < 0 ? T.length : hiT);
    const N = H.length, K = E.length, Wd = K + 1;
    if (!N || !K) return null;
    const dp = new Float32Array((N + 1) * Wd), bk = new Int8Array((N + 1) * Wd);
    let best = 0, bi = 0, bj = 0;
    for (let i = 1; i <= N; i++) for (let j = 1; j <= K; j++) {
      const ok = same(H[i - 1], E[j - 1].k) || E[j - 1].free;
      const m = dp[(i - 1) * Wd + j - 1] + (ok ? 2 : -1.5), l = dp[i * Wd + j - 1] - (E[j - 1].free ? 0 : 1.2), u = dp[(i - 1) * Wd + j] - 1;
      let v = 0, b = 0; if (m > v) { v = m; b = ok ? 1 : 4; } if (l > v) { v = l; b = 2; } if (u > v) { v = u; b = 3; }
      // the model often writes one word as two (أن رحمن for الرحمن, أنا عمد for أنعمت), or two words as one
      if (i >= 2 && H[i - 2].length + H[i - 1].length >= 4 && !ok && !same(H[i - 2], E[j - 1].k) && same(H[i - 2] + H[i - 1], E[j - 1].k)) { const t = dp[(i - 2) * Wd + j - 1] + 2.5; if (t > v) { v = t; b = 5; } }
      // (only when the heard word is not simply the first of the two: يخدعون + إلا differ by one letter)
      if (j >= 2 && E[j - 1].k2 && !ok && H[i - 1].length >= 4 && !same(H[i - 1], E[j - 2].k) && same(H[i - 1], E[j - 1].k2)) { const t = dp[(i - 1) * Wd + j - 2] + 3.5; if (t > v) { v = t; b = 6; } }
      dp[i * Wd + j] = v; bk[i * Wd + j] = b;
      if (i >= N - 1 && v > best) { best = v; bi = i; bj = j; }
    }
    const tok = {}, heard = {}; let i = bi, j = bj, firstWi = Infinity, lastWi = -1, hits = 0;
    while (i > 0 && j > 0 && bk[i * Wd + j]) {
      const b = bk[i * Wd + j], wi = E[j - 1].wi, edge = i === N || (cutStart && i === 1);
      if (b === 1 && mk && !E[j - 1].free && !sameSpelling(H[i - 1], E[j - 1].k) && sameSound(H[i - 1], E[j - 1].k) && !edge) {
        tok[j - 1] = 'mk'; heard[wi] = Hr[i - 1]; firstWi = Math.min(firstWi, wi); lastWi = Math.max(lastWi, wi); i--; j--;   // makharij
      }
      else if (b === 1) { tok[j - 1] = 'ok'; hits++; firstWi = Math.min(firstWi, wi); lastWi = Math.max(lastWi, wi); i--; j--; }
      else if (b === 4 && edge) { i--; j--; }
      else if (b === 4) { tok[j - 1] = 'wr'; heard[wi] = Hr[i - 1]; firstWi = Math.min(firstWi, wi); lastWi = Math.max(lastWi, wi); i--; j--; }
      else if (b === 5) { tok[j - 1] = 'ok'; hits += 2; firstWi = Math.min(firstWi, wi); lastWi = Math.max(lastWi, wi); i -= 2; j--; }
      else if (b === 6) { tok[j - 1] = tok[j - 2] = 'ok'; hits++; firstWi = Math.min(firstWi, E[j - 2].wi); lastWi = Math.max(lastWi, wi); i--; j -= 2; }
      else if (b === 2) { tok[j - 1] = 'ms'; j--; } else i--;
    }
    const status = {};
    E.forEach((t, k) => { if (tok[k] && t.wi >= pos) { const p = status[t.wi]; status[t.wi] = !p || p === 'ok' ? tok[k] : p; } });
    return { status, heard, frontier: lastWi, firstWi, overlap: firstWi < pos || pos === 0, hits, heardN: N };
  }

  /** Follows the reciter from overlapping windows. Each window votes, for the words it covers: right, or wrong/missing
   *  (only with a right word heard after it — the reciter went on). A word is right when its right votes win; wrong when
   *  2 windows say so and none says right; a word the windows have moved past (they resume ≤6 words on with 3+ right
   *  words, twice) is decided on its votes, a tie going to the reciter. Only windows continuing from pos vote.
   *  feed(pos, words, cutStart) → {pos: new pos, stop: {wi, kind} | null, frontier}; with opts.hukm (sounds mode with
   *  lp) also hukm: the ahkam settled by this window */
  function tracker(T, n, opts) {
    let good = {}, bad = {}, passedCount = 0, lastFirst = -1; const heardAs = {}, kindAs = {}, subsOf = {}, readings = {}, doubted = {}, edgeVoted = {}, badAt = {}; let ev = null;
    // ahkam (opts.hukm): what each window measured, by place; the reciter's beat; the places already judged
    let H0 = null, beats = []; const holds = new Map(), judged = new Map();
    /** the ahkam this window settles: [{wi, kind, ok, sec, his, said}] — a place is judged once, when 3 windows have
     *  measured it (or the windows have moved on after 2) and at least two thirds agree. id: the place */
    /** the ل of Allah, thick or thin (server/heavy.py: [[frame, how likely thick]…] of a window) against what the word
     *  asks for (opts.heavy(wi): 'A' thick, 'a' thin). Three windows, and only when they are sure: marked under 0.1 /
     *  over 0.9 the wrong way (36 qaris, each judged by weights that never heard him: 0 of 220 places) */
    const thick = new Map();
    function allah(hv, res, U, t) {
      const out = [];
      for (const [f, p] of hv) for (const s of res.spans || []) {
        if (f < s.t0 - 1 || f >= s.t1) continue;
        const u = U[s.u], w = []; for (let k = 0; k < u.n; k++) { const c = opts.heavy(u.wi + k); if (c) w.push([u.wi + k, c]); }
        if (w.length !== 1 || w[0][0] < H0) continue;
        const [wi, c] = w[0], l = thick.get(wi) || { p: [], t: -9, ok: null };
        if (t - l.t > 6) { l.p = []; if (!l.ok) l.ok = null; }   // (he went back over it)
        l.t = t; thick.set(wi, l); if (l.ok != null) continue;
        l.p.push(p); if (l.p.length < 3) continue;
        const m = l.p.slice(-4).sort((a, b) => a - b)[l.p.slice(-4).length >> 1], right = c === 'A' ? m : 1 - m;
        if (right < 0.1 || right > 0.5) { l.ok = right > 0.5; out.push({ id: wi + ':al', wi, kind: c === 'A' ? 'alT' : 'alt', ok: l.ok, said: '', sec: null, his: null }); }
      }
      return out;
    }
    function ahkam(res, t) {
      const out = [], seen = new Set();
      for (const d of res.beat || []) beats.push([t, d]);
      beats = beats.filter(x => t - x[0] < 20);
      const b = beatOf(beats.map(x => x[1]));
      for (const m of res.hukm || []) {
        if (m.wi < H0) continue;
        const j = judged.get(m.id);                         // judged already — a place that wasn't right again when he goes back over it
        if (j) { if (j.ok || t - j.t < 1.5) { j.t = t; continue; } judged.delete(m.id); }
        seen.add(m.id);
        const l = holds.get(m.id) || { n: 0, m, bad: 0, len: [] }; holds.set(m.id, l);
        l.n++; l.last = t;
        if (m.bad) { l.bad++; l.said = m.said; } else if (m.len) l.len.push(m);
      }
      for (const [id, l] of holds) {
        if (t - l.last > 15) { holds.delete(id); continue; }
        if (l.n < 3 && !(l.n >= 2 && !seen.has(id) && t - l.last > 0.5)) continue;
        const h = HUSAIN[l.m.kind];
        let bad = l.bad;
        if (l.len.length) {
          if (!b) continue;                                 // his speed isn't known yet (the first words): wait
          for (const m of l.len) if (h.min ? m.len * FRAME < minBeats(h, b) * b : m.len * FRAME > h.max * b && m.cnt >= 3) bad++;   // (written long too: not a stop after it)
        }
        // (between a third and two thirds say so: not clear — nothing is said against the reciter)
        const share = bad / l.n; if (share > 1 / 3 && share < 2 / 3 && l.n < 6) continue;
        const ok = share < 2 / 3, sec = l.len.map(m => m.len * FRAME).sort((x, y) => x - y);
        holds.delete(id); judged.set(id, { ok, t });
        // (a clear ن before ل ر is often not written by the sounds model: heard → marked; not heard → nothing claimed)
        if (ok && l.m.kind === 'idl') continue;
        // (a munfasil that took long but was written short: stretched, or he paused after it — nothing claimed)
        if (ok && h && h.max && b && sec.length && sec[sec.length >> 1] > h.max * b) continue;
        // his: Husain's length here at the reciter's own speed (slow recitation holds fewer beats: not longer than at 0.25 s)
        out.push({ id, wi: l.m.wi, kind: l.m.kind, ok, said: l.said || '', sec: sec.length ? +sec[sec.length >> 1].toFixed(2) : null, his: h && b ? +(h.his * Math.min(b, 0.25)).toFixed(2) : null });
      }
      return out;
    }
    return {
      reset() { good = {}; bad = {}; passedCount = 0; ev = null; for (const o of [edgeVoted, badAt]) for (const k of Object.keys(o)) delete o[k]; },
      /** the reciter is past this word (accepted, or corrected) */
      accept(wi) { good[wi] = 99; bad[wi] = 0; },
      /** what the windows said about this word so far */
      votes(wi) { return { good: good[wi] || 0, bad: bad[wi] || 0 }; },
      /** every wrong word the windows heard in its place (one per window) */
      readings(wi) { return (readings[wi] || []).slice(); },
      /** not sure yet: one more window has to hear it wrong before it stops (once per word) */
      doubt(wi) { if (doubted[wi]) return false; doubted[wi] = true; bad[wi] = Math.min(bad[wi] || 0, 1); return true; },
      /** forget the votes from here on (after a correction: the reciter says it again) */
      forget(from) {
        for (const o of [good, bad, readings, doubted, edgeVoted, badAt]) for (const k of Object.keys(o)) if (+k >= from) delete o[k];
        passedCount = 0; ev = null;
        for (const o of [holds, judged]) for (const id of [...o.keys()]) if (parseInt(id, 10) >= from) o.delete(id);
      },
      /** t: when the window was heard (seconds; optional). With windows every 0.3 s, neighbours hear almost the same
       *  audio — so a wrong/missing vote, and "moved past", count again for a word only 0.9 s after the last one */
      feed(pos, H, cutStart, t, lp, hv) {
        // lp: the window's log-probabilities (sounds mode) — then its sounds are read from them, and scored (GOP)
        const loose = !!(opts && opts.ph && !opts.makharij), U = opts && opts.ph && (loose ? phLoose(opts.ph) : opts.ph);
        const G = U && lp ? phLp(lp, loose) : null;
        const asHeard = G ? G.raw : H;
        if (G) H = G.ph; else if (loose) H = phFold(H);
        if (!(opts && opts.ph)) t = null;   // (the words model's windows are ≥ 1 s apart: no 0.9 s rule)
        const res = opts && opts.ph ? trackPh(U, pos, phWithoutPreamble(H, U, pos, loose), cutStart, { ...opts, lp: G, asHeard: loose ? asHeard : null, spans: !!hv }) : track(T, pos, H, cutStart, opts);
        if (H0 == null) H0 = pos;
        if (!res) return { pos, stop: null, frontier: pos - 1, quality: 0 };
        const hukm = opts && opts.hukm && G && t != null ? ahkam(res, t) : [];
        if (hv && hv.length && opts.hukm && opts.heavy && t != null) hukm.push(...allah(hv, res, U, t));
        const quality = res.heardN ? res.hits / res.heardN : 0;   // how much of what it heard is in the passage here
        const contiguous = res.firstWi <= pos + 6;
        const okAfter = wi => Object.entries(res.status).some(([x, s2]) => +x > wi && s2 === 'ok');
        for (const [k, st] of Object.entries(res.status)) {
          const wi = +k; if (wi < pos || !contiguous || wi > pos + 15) continue;
          if (st === 'ok') {
            // heard only up to the window's end (its start right, its end not heard yet): no vote — pos would move past
            // it at once, and a wrong haraka at its end, heard a moment later, was never judged (windows every 0.3 s
            // mostly end inside a word). Once the windows have moved past it with nothing wrong heard, it is let go.
            const atEdge = res.edge && res.edge.includes(wi);
            // (the passage's last unit is always at the window's end: nothing comes after it)
            if (!atEdge || res.ended) good[wi] = (good[wi] || 0) + 1; else edgeVoted[wi] = true;
          }
          else if ((okAfter(wi) || (res.lastWrong && wi === n - 1)) && (wi > pos || res.overlap)) {
            // clear evidence — 3+ right words heard after it in this window — counts twice: stop now, not a window later
            const after = Object.entries(res.status).filter(([x, s2]) => +x > wi && s2 === 'ok').length;
            // (the per-frame scores leave no doubt — a mishearing scores near the expected sounds — : counts at once)
            const fresh = t == null || badAt[wi] == null || t - badAt[wi] >= PACE.vote - 1e-6 || !!(res.sure && res.sure[wi]);
            const v = after >= 3 || (res.sure && res.sure[wi] === 2) ? 2 : 1;
            if (fresh) { bad[wi] = (bad[wi] || 0) + v; badAt[wi] = t; } else bad[wi] = Math.max(bad[wi] || 0, v);
            kindAs[wi] = st; if (res.subs) subsOf[wi] = res.subs[wi];
            if (res.heard[wi]) { heardAs[wi] = res.heard[wi]; if (fresh) (readings[wi] = readings[wi] || []).push(res.heard[wi]); }
          }
        }
        const okRun = Object.entries(res.status).filter(([x, st]) => +x >= res.firstWi && st === 'ok').length;
        // the windows resume after pos: just after it (≤6 words on, 3+ right), or — a big skip (an ayah or more) — further
        // on with 4+ right words; twice in a row at about the same place
        const resumes = res.firstWi > pos && ((res.firstWi - pos <= 6 && okRun >= 3) || (res.firstWi - pos <= 40 && okRun >= 4));
        let past;
        if (t == null) {
          passedCount = resumes && (passedCount === 0 || Math.abs(res.firstWi - lastFirst) <= 4) ? passedCount + (okRun >= 5 ? 2 : 1) : 0;
          lastFirst = resumes ? res.firstWi : -1; past = passedCount >= 2;
        } else {
          // windows every 0.3 s: he is past pos when they say so for 0.9 s (or 5+ right words at once; 1.5 s for a big
          // skip: the phrase may come again there); two right words just after pos count too, after 1.8 s. A window in
          // between that shows less (a word cut at its start) doesn't start it over — one that hears pos itself does
          const since = x => x == null ? -1 : t - x + 1e-6;
          const dist = res.firstWi - pos, few = dist > 0 && dist <= 3 && okRun >= 2 && res.hits >= 8;
          if (ev && (t - ev.last > 2.5 || res.status[pos] === 'ok')) ev = null;
          if (resumes || few) {
            if (!ev || Math.abs(res.firstWi - ev.at) > 6) ev = { t0: t, many: null };
            ev.at = res.firstWi; ev.last = t;
            if (resumes && ev.many == null) ev.many = t;
          }
          // (the passage's end heard, and not this word just before it: nothing more is coming)
          const over = res.ended && dist > 0 && dist <= 3 && res.hits >= 6;
          if (over && !ev) ev = { t0: t, many: null, at: res.firstWi, last: t }; else if (over) ev.last = t;
          past = (over && since(ev.t0) >= 0.3) || !!ev && (resumes || few) && ((dist <= 6 && okRun >= 5) || since(ev.many) >= (dist <= 6 ? PACE.many : PACE.big) || (dist <= 3 && since(ev.t0) >= PACE.few));
        }
        while (pos < n) {
          const g = good[pos] || 0, b = bad[pos] || 0, passed = past && pos < res.firstWi;
          // a tie goes to the reciter once a window heard it right (one window may have mis-split the word)
          if (g > b || (g >= 1 && g >= b)) { pos++; continue; }
          if (passed && b === 0 && edgeVoted[pos]) { pos++; continue; }   // heard right up to a window's end, then moved past
          if (b >= 2 || (passed && b >= 1) || (passed && g === 0 && b === 0)) return { pos, stop: { wi: pos, kind: b ? (kindAs[pos] === 'mk' ? 'mk' : heardAs[pos] ? 'wr' : 'ms') : 'ms', heard: heardAs[pos] || '', subs: b ? subsOf[pos] : null }, frontier: res.frontier, quality, status: res.status, edge: res.edge, line: res.line, hukm };
          break;
        }
        return { pos, stop: null, frontier: res.frontier, quality, status: res.status, edge: res.edge, line: res.line, hukm };
      },
    };
  }

  /** cut a runaway repetition the model sometimes produces ("ما كانت ما كانت ما كانت …"): 3+ repeats of 1–4 words
   *  in a row become one (two in a row stay: هيهات هيهات) */
  // what Whisper writes over silence or noise (from its YouTube subtitles), never Quran
  const PHANTOM = /ترجمة\s+نانسي\s+قنقر|اشتركوا?\s+في\s+القناة|شكرا\s+(لكم\s+)?(على|ل)\s*المشاهدة|نانسي\s+قنقر|موسيقى|\[.*?\]/g;
  function unloop(text) {
    let w = String(text || '').replace(PHANTOM, ' ').trim().split(/\s+/).filter(Boolean);
    for (let n = 1; n <= 4; n++) {
      for (let k = 0; k + 3 * n <= w.length; k++) {
        const g = w.slice(k, k + n).join(' ');
        if (w.slice(k + n, k + 2 * n).join(' ') === g && w.slice(k + 2 * n, k + 3 * n).join(' ') === g) {
          let j = k + n; while (j + n <= w.length && w.slice(j, j + n).join(' ') === g) j += n;
          w = [...w.slice(0, k + n), ...w.slice(j)];
        }
      }
    }
    return w.join(' ');
  }

  /** a reciter's slip is heard the same way each time; a model mishearing a right word usually comes out different
   *  each time (يحبي, then يحت, then يحزي for يهدي) — true when two of the readings are the same word */
  function consistent(rs) {
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      const a = norm(rs[i]), b = norm(rs[j]);
      if (a === b || (Math.min(a.length, b.length) >= 6 && same(a, b))) return true;   // short words: exactly
    }
    return false;
  }

  // ---------- the Quran phoneme model (server/phonemes.py): sounds, checked against the passage's expected sounds ----------
  // The model writes the sounds recited (letters, short vowels, long vowels, shadda as a doubled letter) in the script of
  // site/phon/N.json. Reciters choose madd and ghunna lengths, and stop or join between words: those are not mistakes.
  const PH_DROP = /[ڇ۪ۜـؙ]/g;
  function phNorm(s) {
    return String(s || '').replace(/ٲ/g, 'ء').replace(/۾/g, 'م').replace(PH_DROP, '').replace(/\s+/g, '')
      .replace(/([اۥۦں])\1+/g, '$1')            // long vowel / ghunna: any length is one
      .replace(/ں/g, 'ن')                        // a hidden nun (ikhfa) said plainly is no mistake: the model writes either
      .replace(/(.)\1{2,}/g, '$1$1')            // a held letter (ghunna on a doubled م/ن) is a doubled letter
      .replace(/َ([يو])\1(?![َُِاۥۦ]|$)/g, 'َ$1');   // madd al-leen held at a stop (ٱلۡغَيۡظِ → غَييظ): a doubled ي/و
                                                       // before a consonant is no shadda (that is followed by a vowel)
  }
  const PH_VOWEL = 'َُِ';
  // letters that sound alike (makharij slips): a word heard only with these swapped is a makharij slip
  const PH_PAIRS = ['صس', 'ضد', 'ضظ', 'ظذ', 'ظز', 'ذز', 'طت', 'ثس', 'حه', 'عء', 'قك', 'غخ'];
  const phPair = (a, b) => PH_PAIRS.some(p => (p[0] === a && p[1] === b) || (p[0] === b && p[1] === a));
  // "Makharij" switched off (Hamza: "similar listening words … should be the same in the non-makharij feature"): letters
  // that sound alike are one letter, in the passage and in what was heard. ض and ظ are heard as د or as ز by many
  // reciters: in the passage they may be either (د and ز themselves stay different).
  const PH_FOLD = { 'ص': 'س', 'ث': 'س', 'ط': 'ت', 'ح': 'ه', 'ع': 'ء', 'ٲ': 'ء', 'ق': 'ك', 'غ': 'خ', 'ذ': 'ز', 'ظ': 'ز', 'ض': 'د' };
  const phFold = s => String(s || '').replace(/[صثطحعٲقغذظض]/g, c => PH_FOLD[c]);
  const LOOSE = new WeakMap();
  /** the passage's units with sound-alike letters made one (same lengths: starts and hukm places stay) */
  function phLoose(U) {
    if (LOOSE.has(U)) return LOOSE.get(U);
    const both = fs => { const o = new Set(fs.map(phFold)); for (const f of fs) if (/[ضظ]/.test(f)) for (const v of 'دز') o.add(phFold(f.replace(/[ضظ]/g, v))); return [...o]; };
    const V = U.map(u => ({ ...u, forms: both(u.forms), ...(u.stop ? { stop: phFold(u.stop) } : {}),
      ...(u.tails ? { tails: Object.fromEntries(Object.entries(u.tails).map(([k, f]) => [k, both(f)])) } : {}) }));
    LOOSE.set(U, V); return V;
  }
  /** units of the passage for the phoneme model: [{wi, n, forms}] — wi the unit's first word (passage index), n its
   *  words, forms its sounds (inside the ayah; on its own; and mixed: a stop before or after it) */
  function phUnits(S, passage, phon) {
    const U = [], first = new Map();
    passage.forEach(([ai, k], wi) => { if (!first.has(ai)) first.set(ai, wi); });
    S.forEach((a, ai) => {
      const rows = phon(a.sn, a.an); if (!rows || !first.has(ai)) return;
      let k = 0;
      for (const [n, w, alone, ...splits] of rows) {
        const forms = [phNorm(w)];
        if (alone) {
          const al = phNorm(alone); forms.push(al);
          // a stop on one side only: the start of one form with the end of the other, joined at their longest common
          // stretch (للَااهِ / ءَللَااه → ءَللَااهِ and للَااه)
          const w0 = forms[0]; let bl = 0, bw = 0, ba = 0;
          for (let x = 0; x < w0.length; x++) for (let y = 0; y < al.length; y++) {
            let l = 0; while (x + l < w0.length && y + l < al.length && w0[x + l] === al[y + l]) l++;
            if (l > bl) { bl = l; bw = x; ba = y; }
          }
          if (bl >= 2) forms.push(al.slice(0, ba) + w0.slice(bw), w0.slice(0, bw) + al.slice(ba));
        }
        // a unit of 2+ words said with a stop between them (at a waqf mark inside it, or a breath)
        for (const sp of splits) forms.push(phNorm(sp));
        // ة said as ت or as ه (at a stop or not) is no mistake (Hamza: "that makharij shouldn't count"): the unit's last
        // word, and an inner one where a split stops on it
        const ta = w => /ة[^\u0621-\u064A\u0671]*$/.test(w || '');
        const words = a.d.slice(k, k + n), taVar = fs => {
          const out = [];
          if (ta(words[n - 1])) for (const f of fs) {
            if (/[َا]ه$/.test(f)) out.push(f.slice(0, -1) + 'ت');
            if (/ت[َُِ]ن?$/.test(f)) out.push(f.replace(/ت[َُِ]ن?$/, 'ه'));
            if (/تَن$/.test(f)) out.push(f.slice(0, -1) + 'ا');         // (ةٗ as ـَتَا: زِينَةٗۚ in Husain's recitation)
          }
          if (words.slice(0, -1).some(ta)) for (const f of fs) if (/[َا]ه(?![َُِاۥۦ]|$)/.test(f)) {
            out.push(f.replace(/([َا])ه(?![َُِاۥۦ]|$)/g, '$1ت'));
            if (words.slice(0, -1).some(w => /ة[\u064B\u0657]/.test(w))) out.push(f.replace(/([َا])ه(?![َُِاۥۦ]|$)/g, '$1تَا'));
          }
          return out;
        };
        forms.push(...taVar(forms));
        // restarting at an inner word (after a correction there, pos is inside the unit): the unit from that word on.
        // Where each inner word starts in the wasl form: where a split (stopped there, the rest afresh) stops sharing
        // its end with it.
        let tails = null, starts = null;
        if (n > 1) {
          const w0 = forms[0];
          let bs = splits.map(sp => { const p = phNorm(sp); let q = 0; while (q < p.length && q < w0.length && p[p.length - 1 - q] === w0[w0.length - 1 - q]) q++; return w0.length - q; }).sort((x, y) => x - y);
          const okB = v => v.length === n - 1 && v.every((b, x) => b > 0 && b < w0.length && (x === 0 || b > v[x - 1]));
          if (!okB(bs)) {
            // (a split equal to the wasl form was dropped): each inner word by its first sound — the first letter of
            // its plain spelling (after ال / a hamzat wasl), searched for after the previous word's start
            bs = []; let from = 0;
            for (let x = 1; x < n; x++) {
              let sp = String([].concat(a.i[k + x])[0] || '').replace(/[أإآ]/g, 'ء');
              sp = sp.startsWith('ال') ? sp.slice(2) : sp[0] === 'ا' ? sp.slice(1) : sp;
              // (not before the sounds of the word before it: وَمِنكُم مُّؤۡمِن — the م of مُؤۡمِن, not the one in مِنكُم)
              const prev = String([].concat(a.i[k + x - 1]).join('')).replace(/^ال/, '').replace(/[^ء-غف-ي]|[اويىآ]/g, '').length;
              const at = sp ? w0.indexOf(sp[0], from + Math.max(2, prev)) : -1;
              if (at < 0) { bs = []; break; }
              bs.push(at); from = at;
            }
          }
          // (a stop before بِـ after a م shares one sound too many with كُمم|بِ: start at the word's own first letter)
          bs = bs.map((b, x) => { const c = String([].concat(a.i[k + x + 1])[0] || '').replace(/[أإآ]/g, 'ء')[0], q = w0.indexOf(c, b); return w0[b] !== c && q > b && q - b <= 3 ? q : b; });
          if (okB(bs)) {
            tails = {}; starts = [0, ...bs];
            bs.forEach((b, x) => {
              // (a letter doubled by the word before — idgham, ٱل's sun letter — is single when started afresh)
              const t = w0[b] === w0[b + 1] ? w0.slice(b + 1) : w0.slice(b), tf = [t, ...['ءَ', 'ءِ', 'ءُ'].map(h => h + t)];   // (a hamzat wasl said afresh)
              // …with a stop further on in the unit
              for (const F of forms.slice(1)) { const q = phMap(w0, F).at[b], f = F.slice(F[q] === F[q + 1] ? q + 1 : q); if (f.length >= 2 && f[0] === t[0]) tf.push(f); }
              tf.push(...taVar(tf));
              for (const f of tf.slice()) {
                if (PH_VOWEL.includes(f.slice(-1))) tf.push(f.slice(0, -1));
                if (f.slice(-1) === 'ن' && PH_VOWEL.includes(f.slice(-2, -1))) tf.push(f.slice(0, -2));
              }
              tails[x + 1] = [...new Set(tf)].filter(f => f.length >= 2);
            });
          }
        }
        // a stop after the unit may drop its last vowel (and tanween's ن)
        for (const f of forms.slice()) {
          if (PH_VOWEL.includes(f.slice(-1))) forms.push(f.slice(0, -1));
          if (f.slice(-1) === 'ن' && PH_VOWEL.includes(f.slice(-2, -1))) forms.push(f.slice(0, -2));
        }
        const unit = { wi: first.get(ai) + k, n, forms: [...new Set(forms)].filter(Boolean), ...(tails ? { tails, starts } : {}) };
        if (alone && !/ة[^\u0621-\u064A\u0671]*$/.test(words[n - 1])) unit.stop = phNorm(alone);   // how it ends at a stop
        unit.hukm = hukmOf(w, words, starts, k === 0 && ((a.an === 1 && MUQ.has(a.sn)) || (a.sn === 42 && a.an === 2)));
        unit.hukm = unit.hukm.filter(h => h.kind !== 'mun' || !MUN_FREE.has(`${a.sn}:${a.an}:${k + h.x}`));
        U.push(unit);
        k += n;
      }
    });
    return U;
  }
  // ---------- ahkam (tajweed): the rules of Hamza's book (Ta'lim al-Quran, Practice Book), on the words they fall on ----------
  // The phonetizer marks them in the expected sounds (site/phon): a madd is a long vowel written 4 or 6 times, ghunna a
  // letter held 3–4 times, ikhfa ںںں, the small meem ۾۾۾, qalqala ڇ. phNorm drops all that; here it is read back.
  //   mut  madd before ء in the same word (جَآءَ)            laz  madd with tashdeed (ٱلضَّآلِّينَ), and the opening letters
  //   mun  madd before ء of the next word (بِمَآ أُنزِلَ), and يَٰٓأَيُّهَا / هَٰٓؤُلَآءِ — Husain holds it like any long vowel
  //   ghu  ghunna on مّ نّ            idg  two words joined with ghunna (ي و م ن)      ikh  ikhfa of ن / tanween
  //   idl  ن / tanween joined to ل ر, no ghunna          wqf  a stop made on sukoon (found by the silence, not here)
  //   iql  the small meem (مِنۢ بَعۡدِ)   sha  م before ب
  // (Not qalqala: with its bounce cut out of a recording the sounds model still writes it — it can't tell. Nor heavy / light ر.)
  // The munfasil places (sura/ayah:word from 0) where Husain's own is long: 101 at a waqf mark (he stopped there, or
  // stretched it), 9 without one (لَنَآ أَوۡ 7:53). A reciter may hold it there too: never marked. Elsewhere he reads it short.
  const MUN_FREE = new Set(('2/32:7,76:11,106:10,114:12,127:9,128:12,170:13,190:7,195:9,282:94,286:42 3/35:13 '
    + '4/16:8,35:16,86:7,88:8,94:32,101:16 5/87:11,104:15,109:10 6/53:10,141:26,148:28 '
    + '7/27:14,31:10,53:22,64:9,150:11,155:21 8/46:8,59:4 9/49:6,69:22,118:25 10/15:24,68:18,71:19 '
    + '11/10:9,29:14,37:8,41:6,51:10,56:12,62:7,68:3,78:21,95:3 12/37:14,53:10,88:16,100:36,109:10 13/19:10 '
    + '14/9:24,34:10 16/18:5,65:9 17/1:16,107:5 19/51:3,58:20 20/94:6 21/44:15,75:2,77:5 22/38:5 23/100:5 '
    + '24/22:16 27/52:4,59:7,60:19 28/7:15,34:9,48:11,57:7,60:12,78:5 29/8:14,26:7 30/10:5,24:14,50:9 '
    + '31/21:13,23:9 32/22:8 34/50:12 35/18:17 37/11:6,105:2 38/35:11 39/3:15 41/39:16,40:7 42/13:16 43/51:14 '
    + '44/5:2 46/15:38 49/9:25,13:10 52/32:3 56/41:2 57/22:15 58/1:13,6:6,21:4 66/8:39 70/39:0 74/16:0 98/6:11').split(' ')
    .flatMap(x => { const [sn, l] = x.split('/'); return l.split(',').map(y => sn + ':' + y); }));
  function hukmOf(raw, words, starts, letters) {                        // letters: الٓمٓ — only its madds
    const m = phNormIdx(raw), s = m.s, out = [];
    for (let p = 0; p < s.length; p++) {
      const a = m.idx[p], b = p + 1 < s.length ? m.idx[p + 1] : raw.length, c = raw[a];
      let n = 1; while (raw[a + n] === c) n++;
      let x = 0; if (starts) while (x + 1 < starts.length && starts[x + 1] <= p) x++;
      const w = words[x] || '';
      if ('اۥۦ'.includes(c) && n >= 4) {
        let kind = 'laz';
        if (n < 6) {
          const wordEnd = p === s.length - 1 || (starts && starts.includes(p + 1));
          kind = wordEnd || /^[وفأ]?َ?[يه]َٰٓ/.test(w.replace(/[ـ۞\s]/g, '')) && p - (starts ? starts[x] : 0) <= 4 ? 'mun' : 'mut';
        }
        out.push({ p, len: 1, x, kind });
      } else if (c === 'ں' && !letters) out.push({ p, len: 1, x, kind: 'ikh' });
      else if (c === '۾') {
        if (p && s[p - 1] === 'م' && raw[m.idx[p - 1]] === '۾') continue;   // (۾۾۾ is two letters here)
        out.push({ p, len: s[p + 1] === 'م' && raw[m.idx[p + 1]] === '۾' ? 2 : 1, x, kind: /[ۭۢ]/.test(w) ? 'iql' : 'sha' });
      } else if ('منوي'.includes(c) && n >= 3 && !letters && !(p && s[p - 1] === s[p])) {
        const joined = starts && starts.some(q => q > 0 && q >= p && q <= p + 2);
        out.push({ p, len: 2, x: joined ? Math.max(0, starts.findIndex(q => q > 0 && q >= p && q <= p + 2) - 1) : x, kind: joined || 'وي'.includes(c) ? 'idg' : 'ghu' });
      }
      // ن / tanween before ل or ر: joined, no ghunna
      if ('لر'.includes(c) && s[p + 1] === c && starts && x + 1 < starts.length && starts[x + 1] <= p + 1 && starts[x + 1] > p - 1 && /(ن|[\u064B-\u064D\u0656\u0657\u065E\u08F0-\u08F2]ا?ى?)[^ء-ي]*$/.test(w)) out.push({ p, len: 2, x, kind: 'idl' });
    }
    return out;
  }
  // basmala, isti'adha, "sadaqallahul azim" as the sounds model writes them (said around a recitation, not in it)
  let PH_PRE = null;
  const phPre = () => PH_PRE || (PH_PRE = ['بِسمِللَااهِررَحمَاانِررَحِۦۦم', 'ءَعُۥۥذُبِللَااهِمِنَششَيطَاانِررَجِۦۦم',
    'صَدَقَللَااهُلعَظِۦۦم'].map(phNorm));
  /** the heard sounds without a preamble: whole ones anywhere (a few sounds may differ), and the part of one cut off at
   *  the window's start or end — unless the passage here contains it (al-Fatiha 1:1, an-Naml 27:30) */
  function phWithoutPreamble(h, U, pos, loose) {
    h = phNorm(h);
    const near = U.filter(u => u.wi + u.n > pos - 15 && u.wi <= pos + 25).map(u => u.forms[0]).join('');
    for (const p of loose ? phPre().map(phFold) : phPre()) {
      // (10: also بِسۡمِ ٱللَّهِ مَجۡر۪ىٰهَا 11:41; its end: فَٱسۡتَعِذۡ بِٱللَّهِ مِنَ ٱلشَّيۡطَٰنِ ٱلرَّجِيمِ 16:98, ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ 41:2)
      if (near.includes(p.slice(0, 10)) || near.includes(p.slice(-10))) continue;
      const L = p.length, tol = Math.floor(L * 0.15);
      for (let i = 0; i + L - tol <= h.length;) {           // whole
        let best = null;
        for (let e = i + L - tol; e <= Math.min(h.length, i + L + tol); e++) {
          const d = lev(p, h.slice(i, e)); if (d <= tol && (!best || d < best.d)) best = { d, e };
        }
        if (best) { h = h.slice(0, i) + h.slice(best.e); } else i++;
      }
      for (let k = Math.min(L - 1, h.length); k >= 8; k--) { // cut at the start: its end; at the end: its start
        if (lev(p.slice(L - k), h.slice(0, k)) <= 1) { h = h.slice(k); break; }
      }
      for (let k = Math.min(L - 1, h.length); k >= 8; k--) {
        if (lev(p.slice(0, k), h.slice(h.length - k)) <= 1) { h = h.slice(0, h.length - k); break; }
      }
    }
    return h;
  }
  /** edit distance of f against h[i..e] for every end e (one row per start); prefix: also f's best prefix at each e */
  function phRow(f, h, i, maxLen) {
    const L = f.length, M = Math.min(h.length - i, maxLen);
    let prev = new Array(M + 1), cur = new Array(M + 1);
    for (let e = 0; e <= M; e++) prev[e] = e;              // f[0..0) vs h[i..i+e)
    const pre = prev.slice();                              // best over f-prefixes (for a word cut at the window's end)
    for (let a = 1; a <= L; a++) {
      cur[0] = a;
      for (let e = 1; e <= M; e++) {
        const sub = prev[e - 1] + (f[a - 1] === h[i + e - 1] ? 0 : 1);
        cur[e] = Math.min(sub, prev[e] + 1, cur[e - 1] + 1);
        if (cur[e] < pre[e]) pre[e] = cur[e];
      }
      [prev, cur] = [cur, prev];
    }
    return { full: prev.slice(), pre };
  }
  /** the operations turning f into h (for deciding wrong vs makharij): substitutions as pairs, and other edits */
  function phDiff(f, h) {
    const L = f.length, M = h.length, d = [];
    for (let a = 0; a <= L; a++) { d.push(new Array(M + 1)); d[a][0] = a; }
    for (let e = 0; e <= M; e++) d[0][e] = e;
    for (let a = 1; a <= L; a++) for (let e = 1; e <= M; e++)
      d[a][e] = Math.min(d[a - 1][e - 1] + (f[a - 1] === h[e - 1] ? 0 : 1), d[a - 1][e] + 1, d[a][e - 1] + 1);
    const subs = []; let other = 0, a = L, e = M;
    while (a > 0 || e > 0) {
      if (a > 0 && e > 0 && d[a][e] === d[a - 1][e - 1] + (f[a - 1] === h[e - 1] ? 0 : 1)) { if (f[a - 1] !== h[e - 1]) subs.push([f[a - 1], h[e - 1]]); a--; e--; }
      else if (a > 0 && d[a][e] === d[a - 1][e] + 1) { other++; a--; } else { other++; e--; }
    }
    return { subs, other };
  }
  /** aligns form f to the heard h: at[a] = where f's a-th sound is in h (at[f.length] = its end), bad[a] = the edits at it */
  function phMap(f, h) {
    const L = f.length, M = h.length, d = [];
    for (let a = 0; a <= L; a++) { d.push(new Array(M + 1)); d[a][0] = a; }
    for (let e = 0; e <= M; e++) d[0][e] = e;
    for (let a = 1; a <= L; a++) for (let e = 1; e <= M; e++)
      d[a][e] = Math.min(d[a - 1][e - 1] + (f[a - 1] === h[e - 1] ? 0 : 1), d[a - 1][e] + 1, d[a][e - 1] + 1);
    const at = new Array(L + 1).fill(0), bad = new Array(L + 1).fill(0); let a = L, e = M; at[L] = M;
    while (a > 0 || e > 0) {
      if (a > 0 && e > 0 && d[a][e] === d[a - 1][e - 1] + (f[a - 1] === h[e - 1] ? 0 : 1)) { if (f[a - 1] !== h[e - 1]) bad[a - 1]++; a--; e--; at[a] = e; }
      else if (a > 0 && d[a][e] === d[a - 1][e] + 1) { a--; bad[a]++; at[a] = e; }
      else { e--; bad[Math.max(0, a - 1)]++; }      // a sound too many: belongs to the one before it
    }
    return { at, bad };
  }
  /** where each word of a joined unit is in form f: [[word, start, end], …] — null when the unit's word starts aren't
   *  known. A form that begins at an inner word (tails) has only the words from there on */
  function phWords(u, f, from) {
    if (u.n === 1) return [[u.wi, 0, f.length]];
    if (!u.starts) return null;
    let k = from || 0;
    if (!k && !u.forms.includes(f) && u.tails) for (const x of Object.keys(u.tails)) if (u.tails[x].includes(f)) { k = +x; break; }
    const base = u.starts[k], { at } = phMap(u.forms[0].slice(base), f), out = [];
    for (let x = k; x < u.n; x++) out.push([u.wi + x, x === k ? 0 : at[u.starts[x] - base], x === u.n - 1 ? f.length : at[u.starts[x + 1] - base]]);
    return out;
  }
  // ---------- GOP (goodness of pronunciation): the model's per-frame scores, checked against the expected sounds ----------
  // The server can send the window's log-probabilities (`lp`: frames × 43, each −16·log p as a byte, base64). The best
  // guess per frame (the `ph` string) throws away how sure the model was; with lp a unit is scored by forcing the
  // expected sounds onto its frames (CTC Viterbi) and comparing with the same unit said with a slip.
  const PH_VOC = ' ءبتثجحخدذرزسشصضطظعغفقكلمنهويۦۥاَُِ۪ـٲڇں۾ؙۜ'.split('');   // index = the model's token id (0 = blank)
  PH_VOC[29] = 'ا'; PH_VOC[30] = 'ۦ'; PH_VOC[31] = 'ۥ';
  const PH_ID = new Map(PH_VOC.map((c, k) => [c, k]));
  const PH_BLANKISH = [0, 35, 36, 38, 41, 42];             // blank and the marks phNorm drops
  const PH_LONG = new Set('اۥۦں');
  const PH_RE = new Set('اۥۦن');                          // (Viterbi: may come again after a blank — a held ghunna too)
  /** decodes lp → { T, cls(t, c) log-prob of class c (a phNorm letter, or '' for blank), ph: greedy string, at / to:
   *  first frame of each greedy letter, and the frame after its last } */
  function phLp(b64, loose) {
    if (!b64) return null;
    let bytes;
    if (typeof Buffer !== 'undefined') bytes = Uint8Array.from(Buffer.from(b64, 'base64'));
    else { const s = atob(b64); bytes = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i); }
    const V = 43, T = Math.floor(bytes.length / V); if (!T) return null;
    const lse = (a, b) => a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b));
    const L = new Float32Array(T * V);
    for (let i = 0; i < T * V; i++) L[i] = -bytes[i] / 16;
    // (makharij off: a sound-alike letter's probability counts for its one letter; what was really written is kept in raw)
    const top = loose ? new Uint8Array(T) : null;
    if (loose) for (let t = 0; t < T; t++) {
      const o = t * V; let b0 = 0; for (let k = 1; k < V; k++) if (L[o + k] > L[o + b0]) b0 = k;
      top[t] = b0;
      for (const [a, b] of Object.entries(PH_FOLD)) { const x = o + PH_ID.get(a), y = o + PH_ID.get(b); L[y] = lse(L[y], L[x]); L[x] = -99; }
    }
    const blank = new Float32Array(T), ham = new Float32Array(T), mim = new Float32Array(T), nun = new Float32Array(T);
    let ph = '', raw = '', prev = 0; const at = [], to = [];
    for (let t = 0; t < T; t++) {
      const o = t * V; let b = -Infinity; for (const k of PH_BLANKISH) b = lse(b, L[o + k]);
      blank[t] = b; ham[t] = lse(L[o + 1], L[o + 37]); mim[t] = lse(L[o + 24], L[o + 40]); nun[t] = lse(L[o + 25], L[o + 39]);
      let best = 0; for (let k = 1; k < V; k++) if (L[o + k] > L[o + best]) best = k;
      if (best && best !== prev) { ph += PH_VOC[best]; raw += loose && phFold(PH_VOC[top[t]]) === PH_VOC[best] ? PH_VOC[top[t]] : PH_VOC[best]; at.push(t); to.push(t + 1); } else if (best) to[to.length - 1] = t + 1;
      prev = best;
    }
    const cls = (t, c) => c === '' ? blank[t] : c === 'ء' ? ham[t] : c === 'م' ? mim[t] : c === 'ن' ? nun[t] : L[t * V + PH_ID.get(c)];
    return { T, cls, ph, raw, at, to };
  }
  /** phNorm with, for each letter of the result, the index of the raw letter it came from */
  function phNormIdx(raw) {
    let a = [];
    for (let i = 0; i < raw.length; i++) {
      let c = raw[i];
      if (c === 'ٲ') c = 'ء'; else if (c === '۾') c = 'م';
      if (/[ڇ۪ۜـؙ\s]/.test(c)) continue;
      a.push([c, i]);
    }
    a = a.filter((x, k) => !(k && PH_LONG.has(x[0]) && a[k - 1][0] === x[0]));
    a = a.map(x => x[0] === 'ں' ? ['ن', x[1]] : x);
    a = a.filter((x, k) => !(k > 1 && a[k - 1][0] === x[0] && a[k - 2][0] === x[0]));
    const out = [];
    for (let k = 0; k < a.length; k++) {
      const n = a[k + 3];
      if (a[k][0] === 'َ' && a[k + 1] && 'يو'.includes(a[k + 1][0]) && a[k + 2] && a[k + 2][0] === a[k + 1][0] && n && !'َُِاۥۦ'.includes(n[0])) {
        out.push(a[k], a[k + 1]); k += 2; continue;
      }
      out.push(a[k]);
    }
    return { s: out.map(x => x[0]).join(''), idx: out.map(x => x[1]) };
  }
  /** the best CTC path's log-probability of the sounds f over frames [t0, t1): blanks between letters and at both ends,
   *  a long vowel any length (it may come back after a blank) */
  function phViterbi(G, f, t0, t1) {
    const L = f.length, S = 2 * L + 1, NEG = -1e9;   // states: blank, f[0], blank, f[1], …, blank
    let prev = new Float64Array(S).fill(NEG), cur = new Float64Array(S);
    const em = (t, s) => G.cls(t, s & 1 ? f[s >> 1] : '');
    prev[0] = em(t0, 0); if (L) prev[1] = em(t0, 1);
    for (let t = t0 + 1; t < t1; t++) {
      for (let s = 0; s < S; s++) {
        let b = prev[s];
        if (s > 0 && prev[s - 1] > b) b = prev[s - 1];
        if (s & 1 && s > 1 && f[(s >> 1) - 1] !== f[s >> 1] && prev[s - 2] > b) b = prev[s - 2];
        if (s & 1 && s > 1 && PH_RE.has(f[s >> 1]) && f[(s >> 1) - 1] === f[s >> 1] && prev[s - 2] > b) b = prev[s - 2];
        if (!(s & 1) && s > 1 && PH_RE.has(f[(s >> 1) - 1]) && prev[s - 1] > b) b = prev[s - 1];
        cur[s] = b + em(t, s);
      }
      // a long vowel again after a blank: blank after it → the vowel state
      for (let s = 1; s < S; s += 2) if (PH_RE.has(f[s >> 1]) && prev[s + 1] + em(t, s) > cur[s]) cur[s] = prev[s + 1] + em(t, s);
      [prev, cur] = [cur, prev];
    }
    return Math.max(prev[S - 1], L ? prev[S - 2] : NEG);
  }
  // (measured on al-Mulk, Minshawy, 6 s windows: a word said right but written wrong by the best guess scores lh − le
  // 0–3 (90%: ≤ 10); a wrong word 50–130, a wrong vowel 9–20, a makharij slip 10–16. A last vowel not said at a stop
  // scores `said` ≤ −5.7.)
  const UNSURE = {};
  // certain: only a different word scores this far from the expected one (mishearings ≤ ~10) — one window stops
  // how long the windows must agree (s): PACE.vote — a wrong vote counts again; many / big / few — he is past a word that
  // wasn't heard (3+ right words after it / an ayah or more further on / only 2 right words after it)
  const PACE = { vote: 0.6, many: 0.6, big: 1.2, few: 1 };
  const GOP = { vowel: 2.5, said: -4, doubt: 5, sure: 8, certain: 25 };
  /** the frames of h[i..e) (h = phNormIdx(G.ph).s): from just after the letter before it to the letter after it */
  function phFrames(G, map, i, e) {
    const fr = k => G.at[map.idx[k]];
    const t0 = i > 0 ? Math.min(fr(i), fr(i - 1) + 1) : 0, t1 = e < map.idx.length ? fr(e) : G.T;
    return [Math.max(0, Math.min(t0, fr(i) - 1)), Math.max(t1, fr(i) + 1)];
  }

  /** a unit heard right but for its last vowel: forms with it (and tanween's ن) scored against the same with another
   *  vowel; the other vowel clearly more likely, and a vowel clearly said → what was heard (with that vowel), else null */
  function phFinalVowel(G, map, u, span, i, e, log) {
    const L = span.length;
    const full = u.forms.filter(f => f.startsWith(span) && ((f.length === L + 1 && PH_VOWEL.includes(f[L])) ||
      (f.length === L + 2 && PH_VOWEL.includes(f[L]) && f[L + 1] === 'ن')));
    if (!full.length) return null;
    const [t0, t1] = phFrames(G, map, i, e);
    let le = -Infinity, la = -Infinity, alt = null;
    for (const f of full) {
      le = Math.max(le, phViterbi(G, f, t0, t1));
      for (const v of PH_VOWEL) {
        const g = span + v + f.slice(L + 1); if (u.forms.includes(g)) continue;
        const x = phViterbi(G, g, t0, t1); if (x > la) { la = x; alt = g; }
      }
    }
    if (!alt) return null;
    const l0 = phViterbi(G, span, t0, t1);
    if (log) log({ wi: u.wi, kind: 'vowel', d: la - le, said: la - l0, span, alt });
    // (the other vowel more likely but hardly said: not sure — no vote; windows every 0.3 s alternate between two frame
    // phases, and a soft vowel often shows in only one of them)
    return la - le > GOP.vowel ? (la - l0 > GOP.said ? alt : UNSURE) : null;
  }

  // How Husain bs (Hamza's teacher) holds each of them: measured on all his recordings (24 h, a whole khatm, 41,000
  // places) in beats — one short syllable (consonant + haraka) at the speed he is reciting there, so a faster or slower
  // reciter is compared fairly. `his`: his usual length; `min`: [at his speed or faster, in slow recitation] — under it
  // the sound isn't held. His plain sounds: a long vowel 1.2 beats (99% under 1.6), a shadda 1.25 (1.8), a clear ن 0.9
  // (1.25); his held ones, 99% over 5.1 (mut), 8.0 (laz), 2.4 (ghunna, ikhfa, small meem). Slow recitation (Husary, 0.38 s
  // a beat against Husain's 0.21) holds them fewer beats: ghunna from 2.0, ikhfa 1.8, mut 3.7 — hence the second number.
  // Madd munfasil: all 3,097 places measured are short (where it looked long he had stopped at a waqf mark), so a `max`.
  const HUSAIN = {
    mut: { his: 7.5, min: [3.5, 2.7] }, laz: { his: 12, min: [6, 4.5] }, mun: { his: 1.2, max: 2.8 },
    ghu: { his: 3.5, min: [2.05, 1.8] }, idg: { his: 3.4, min: [2.05, 1.8] }, ikh: { his: 3.4, min: [1.8, 1.55] },
    iql: { his: 3.6, min: [2.05, 1.8] }, sha: { his: 3.6, min: [2.05, 1.8] },
  };
  const minBeats = (h, sec) => { const x = Math.max(0, Math.min(1, (sec - 0.25) / 0.13)); return h.min[0] + (h.min[1] - h.min[0]) * x; };
  const FRAME = 0.04;                                      // seconds per frame of the sounds model
  /** the short syllables (consonant + haraka) in this window: how long each took, in frames. (One before another short
   *  syllable is the measure; before a sukoon or a long vowel they are ~8% shorter: Husain, Minshawy and Husary alike) */
  function phBeat(G, map) {
    const h = map.s, N = h.length, d = [], fr = k => G.at[map.idx[k]], C = k => !PH_VOWEL.includes(h[k]) && !PH_LONG.has(h[k]);
    for (let k = 1; k + 3 < N; k++)
      if (C(k) && h[k - 1] !== h[k] && PH_VOWEL.includes(h[k + 1]) && C(k + 2)) { const x = (fr(k + 2) - fr(k)) * (PH_VOWEL.includes(h[k + 3]) ? 1 : 1.08); if (x * FRAME < 0.7) d.push(x); }
    return d;
  }
  /** the reciter's beat (seconds): the middle 60% of those syllables, averaged; null while too few were heard */
  function beatOf(d) {
    if (d.length < 6) return null;
    d = [...d].sort((a, b) => a - b);
    const m = d.slice(Math.floor(d.length * 0.2), Math.ceil(d.length * 0.8));
    return FRAME * m.reduce((a, b) => a + b, 0) / m.length;
  }
  /** the ahkam of unit u, heard at h[i..i+span.length): [{wi, id, kind, len (frames), cnt | said | gap …}] — only what this
   *  window can tell: the sound after a held one has to be heard too. cut: the window ends inside the unit */
  function phHukm(G, map, u, span, i, cutStart, cut) {
    const out = [], f0 = cut ? u.forms[0].slice(0, span.length) : u.forms[0], h = map.s, N = h.length, raw = G.ph;
    const fr = k => G.at[map.idx[k]], end = k => (k + 1 < N ? map.idx[k + 1] : raw.length), off = k => G.to[end(k) - 1];
    const m = phMap(f0, span);
    for (const s of u.hukm || []) {
      const q = m.at[s.p], k = i + q, c = f0[s.p]; if (!(q < span.length) || s.p >= f0.length || (cutStart && k < 2)) continue;
      // the sound before it has to be right, and run on into it: he may have stopped there (شَدِيدٞۖ وَمَكۡرُ: nothing to join)
      if (s.p && (q === 0 || span[q - 1] !== f0[s.p - 1] || (fr(k) - off(k - 1)) * FRAME > 0.3)) continue;
      const r = { wi: u.wi + s.x, id: u.wi + ':' + s.p + s.kind, kind: s.kind };
      if (span[q] === 'ن' && c !== 'ن') {                  // the ن said clearly where it joins the next letter (or becomes م)
        if (k + 1 >= N || (fr(k + 1) - off(k)) * FRAME > 0.4) continue;   // (he stopped between the two words)
        out.push({ ...r, bad: true, said: 'ن' }); continue;
      }
      if (span[q] !== c) continue;
      if (s.kind === 'idl') { out.push({ ...r, bad: false }); continue; }
      const L = s.len === 2 && span[q + 1] === c ? 2 : 1, next = k + L;
      if (next < N) out.push({ ...r, len: fr(next) - fr(k), cnt: end(k + L - 1) - map.idx[k] });   // (else: still going)
    }
    // waqf: a stop is made on sukoon — his own vowel (or tanween) said, then silence. (ة: Hamza asked to leave it alone)
    const e = i + span.length, last = h[e - 1];
    if (u.stop && e < N && (fr(e) - off(e - 1)) * FRAME >= 0.6) {
      const tail = PH_VOWEL.includes(last) ? last : last === 'ن' && PH_VOWEL.includes(h[e - 2]) ? h.slice(e - 2, e) : '';
      if (tail && f0.endsWith(tail) && !u.stop.endsWith(tail)) out.push({ wi: u.wi + u.n - 1, id: u.wi + ':wqf', kind: 'wqf', bad: true, said: tail });
    }
    return out;
  }

  /** one or two sounds said as others (the same number of sounds): [{any: the sound wherever it comes (a vowel: after this
   *  letter), here: in this word}] — what can be a reciter's lehja; null = another word, or sounds missing */
  function phSubs(form, span, word) {
    if (form.length !== span.length) return null;
    const out = [];
    for (let k = 0; k < form.length; k++) if (form[k] !== span[k]) {
      const v = PH_VOWEL.includes(form[k]) && PH_VOWEL.includes(span[k]), any = (v ? form[k - 1] || '' : '') + form[k] + '>' + span[k];
      out.push({ any, here: word + ' ' + any });
    }
    return out.length <= 2 ? out : null;
  }
  /** the phoneme-model counterpart of track(): aligns the window's sounds to the passage's units around pos, reading
   *  from its end (the window's start is free: earlier words, or a repeat), and gives each unit's words a status */
  function trackPh(U, pos, heard, cutStart, opts) {
    const mk = !!(opts && opts.makharij);
    const h = phNorm(heard), N = h.length;
    const spans = opts && opts.spans ? [] : null;
    const G = opts && opts.lp, map = G ? phNormIdx(G.ph) : null, gop = !!(map && map.s === h), log = opts && opts.gopLog;
    if (!N || !U.length) return null;
    // (what he said, with its own letters — makharij off compares them folded)
    const own = opts && opts.asHeard ? (map ? map.idx.map(k => opts.asHeard[k]).join('').replace(/ں/g, 'ن').replace(/۾/g, 'م') : phNorm(opts.asHeard)) : null;
    const show = (i, e) => own && own.length === N && phFold(own) === h ? own.slice(i, e) : h.slice(i, e);
    let u0 = U.findIndex(u => u.wi + u.n > pos - 20); if (u0 < 0) return null;
    let u1 = U.findIndex(u => u.wi > pos + 40); if (u1 < 0) u1 = U.length;
    const K = u1 - u0;
    // score: a unit heard with c edits gains len - 2.5c; a skipped unit loses 0.6 len; a stray heard sound loses 2.6
    const NEG = -1e9, Wd = N + 1;
    const sc = new Float64Array((K + 1) * Wd).fill(NEG), bk = new Int32Array((K + 1) * Wd).fill(-1), how = new Int8Array((K + 1) * Wd);
    const cost = new Map();                               // unit j, start i → {full row, pre row, form}
    const formsOf = u => u.tails && pos > u.wi && pos < u.wi + u.n && u.tails[pos - u.wi] ? u.forms.concat(u.tails[pos - u.wi]) : u.forms;
    // a joined unit may also be heard from an inner word x on: the window starts inside it, or its first words were skipped
    const inner = u => u.tails && u.wi > pos - 14 && u.wi < pos + 12 ? Object.keys(u.tails).map(Number) : [];
    const formsAt = (u, x) => x ? u.tails[x].filter(f => f.startsWith(u.tails[x][0].slice(0, 2))) : formsOf(u);
    const rows = (j, i, x = 0) => {
      const key = (j * Wd + i) * 16 + x; if (cost.has(key)) return cost.get(key);
      const u = U[u0 + j]; let full = null, pre = null, len = 0;
      for (const f of formsAt(u, x)) {
        const r = phRow(f, h, i, f.length * 2 + 6);
        if (!full) { full = r.full.map(x => [x, f.length]); pre = r.pre.slice(); len = f.length; continue; }
        r.full.forEach((x, e) => { if (e < full.length && x < full[e][0]) full[e] = [x, f.length]; });
        r.pre.forEach((x, e) => { if (e < pre.length && x < pre[e]) pre[e] = x; });
      }
      const v = { full, pre, len }; cost.set(key, v); return v;
    };
    for (let j = 0; j <= K; j++) for (let i = 0; i <= N; i++) {
      const at = j * Wd + i;
      // the alignment may start here — further on than the next words only for something said there and not here: a phrase
      // that comes again later (9:2 and 9:3 غَيۡرُ مُعۡجِزِي ٱللَّهِ) is taken as the near one
      const s0 = j < K && U[u0 + j].wi > pos + 6 ? -4 : 0;
      if (sc[at] < s0) { sc[at] = s0; bk[at] = -1; how[at] = 0; }
      const v = sc[at];
      if (i < N && v - 2.6 > sc[at + 1]) { sc[at + 1] = v - 2.6; bk[at + 1] = at; how[at + 1] = 3; }   // a stray sound (costs more than a wrong one: an extra vowel is a slip, not noise)
      if (j === K) continue;
      const len0 = U[u0 + j].forms[0].length;
      const nx = (j + 1) * Wd + i;
      if (v - 0.6 * len0 > sc[nx]) { sc[nx] = v - 0.6 * len0; bk[nx] = at; how[nx] = 2; }   // skipped
      if (i === N) continue;
      const r = rows(j, i);
      r.full.forEach(([c, L], e) => {
        if (!e) return;
        const g = v + Math.max(L - 2.5 * c, -0.5 * L), to = (j + 1) * Wd + i + e;   // (a wrong word costs at most like a skip: the window still counts from before it)
        if (g > sc[to]) { sc[to] = g; bk[to] = at; how[to] = 1; }
      });
      for (const x of inner(U[u0 + j])) {
        if (x > 9) break;
        const gap = bk[at] < 0 ? 0 : 0.6 * U[u0 + j].starts[x];        // (the words before it skipped)
        rows(j, i, x).full.forEach(([c, L], e) => {
          if (!e) return;
          const g = v - gap - 0.5 + L - 2.5 * c, to = (j + 1) * Wd + i + e;
          if (c <= L / 4 && g > sc[to]) { sc[to] = g; bk[to] = at; how[to] = 10 + x; }
        });
      }
    }
    // the end: all of the window heard, the last unit possibly cut short (a prefix of it heard)
    let best = NEG, bj = -1, edgeEnd = null;
    const quiet = !G || !G.to.length || G.T - G.to[G.to.length - 1] >= 6;   // (0.24 s of quiet: he has stopped)
    for (let j = 0; j <= K; j++) {
      const v = sc[j * Wd + N];
      // (the passage's last word heard whole but wrong scores the same as one the window cut short, which isn't judged —
      // a slip on the last word was never caught: يُظۡلَمُونَ said with ز. Nothing comes after it: it is taken as whole)
      let wrongEnd = false;
      if (j === K && u1 === U.length && v <= best && !(edgeEnd && edgeEnd.j < K - 1)) {
        const at = j * Wd + N, L = U[u1 - 1].forms[0].length, said = N - bk[at] % Wd;
        const whole = edgeEnd && rows(edgeEnd.j, edgeEnd.i, edgeEnd.x).pre[N - edgeEnd.i] === 0;
        // (another word altogether scores a little less than "cut short" or than the word before it stretched over it: with
        // the frames showing that he has stopped, the last word is what he said last)
        if (!whole) wrongEnd = (edgeEnd && v === best) || (!!G && quiet && how[at] === 1 && v >= best - 3.5 && said >= Math.max(3, L / 2));
      }
      if (v > best || wrongEnd) { best = v; bj = j; edgeEnd = null; }
      if (j < K) for (const x of inner(U[u0 + j])) if (x <= 9) for (let i = Math.max(0, N - 30); i < N; i++) {
        const r = rows(j, i, x), e = N - i; if (e >= r.pre.length || r.pre[e]) continue;
        const g = sc[j * Wd + i] - (bk[j * Wd + i] < 0 ? 0 : 0.6 * U[u0 + j].starts[x]) - 0.5 + e;
        if (g > best) { best = g; bj = j; edgeEnd = { j, i, x }; }
      }
      if (j < K) for (let i = Math.max(0, N - 30); i < N; i++) {
        const r = rows(j, i), e = N - i; if (e >= r.pre.length) continue;
        const g = sc[j * Wd + i] + e - 2.5 * r.pre[e];
        if (g > best) { best = g; bj = j; edgeEnd = { j, i, x: 0 }; }
      }
    }
    if (best <= 0) return null;
    const status = {}, heardAs = {}, edge = [], sure = {}, subsAt = {}, hold = []; let firstWi = Infinity, lastWi = -1, hits = 0;
    let ended = false;                                     // the passage's last unit heard to its end
    let lastWrong = false;                                 // … and wrong (judged only once he has stopped)
    const markW = (w, st, text) => {
      status[w] = st; if (text != null) heardAs[w] = text;
      if (st !== 'ms') { firstWi = Math.min(firstWi, w); lastWi = Math.max(lastWi, w); }
    };
    const mark = (j, st, text) => {
      const u = U[u0 + j];
      for (let w = u.wi; w < u.wi + u.n; w++) { status[w] = st; if (text != null) heardAs[w] = text; }
      if (st !== 'ms') { firstWi = Math.min(firstWi, u.wi); lastWi = Math.max(lastWi, u.wi + u.n - 1); }
    };
    let at;
    if (edgeEnd) {
      // the cut unit: right if what was heard is its start exactly; otherwise not judged (the window cut it)
      const r = rows(edgeEnd.j, edgeEnd.i, edgeEnd.x), e = N - edgeEnd.i;
      // (it shows the reciter went on, but is no vote that the word was said right: its end isn't heard yet — with a
      // window every 0.3 s most windows end inside a word, and these half-words outvoted a wrong haraka at its end)
      if (r.pre[e] === 0 && e >= 3) {
        hits += e;
        const u = U[u0 + edgeEnd.j], tail = h.slice(edgeEnd.i), all = formsAt(u, edgeEnd.x);
        // the whole word heard (the last of an ayah before the breath is always at the window's end): a vote as usual
        // — with the per-frame scores, not when it's only missing its last vowel: a later window scores that vowel
        const bare = gop && u.forms.some(f => f.length === tail.length + 1 && f.startsWith(tail) && PH_VOWEL.includes(f.slice(-1)));
        const whole = all.includes(tail) && !bare, f = all.find(x => x.startsWith(tail)) || all[0], ws = phWords(u, f, edgeEnd.x);
        if (gop && opts.hukm && !edgeEnd.x && !(cutStart && bk[edgeEnd.j * Wd + edgeEnd.i] < 0 && edgeEnd.i < 3)) hold.push(...phHukm(G, map, u, tail, edgeEnd.i, cutStart, true));
        if (bk[edgeEnd.j * Wd + edgeEnd.i] >= 0) for (let q = 0; q < edgeEnd.x; q++) markW(u.wi + q, 'ms');
        if (u0 + edgeEnd.j === U.length - 1 && e >= Math.min(...all.filter(x => x.startsWith(tail)).map(x => x.length)) - 2) ended = true;
        if (whole || !ws) { for (let w = u.wi + edgeEnd.x; w < u.wi + u.n; w++) markW(w, 'ok'); if (!whole) for (let w = u.wi + edgeEnd.x; w < u.wi + u.n; w++) edge.push(w); }
        // of a joined unit only the words heard: one the reciter went on after is right, the one he is in isn't judged
        // yet, and those after it weren't heard at all (they were let go with the first: a skip there wasn't caught)
        else for (const [w, b, x] of ws) {
          if (e > x && x > b) markW(w, 'ok');
          else if (Math.min(e, x) - b >= 3 || (e >= x && x > b)) { markW(w, 'ok'); edge.push(w); }
        }
      }
      at = edgeEnd.j * Wd + edgeEnd.i;
    } else at = bj * Wd + N;
    const chain = [];
    while (at >= 0 && bk[at] >= 0) { chain.push([at, how[at], bk[at]]); at = bk[at]; }
    chain.reverse();
    chain.forEach(([to, kind, from], n) => {
      const j = Math.floor(from / Wd), i = from % Wd, e = to % Wd;
      if (kind === 2) { mark(j, 'ms'); return; }
      if (kind !== 1 && kind < 10) return;
      const x0 = kind < 10 ? 0 : kind - 10;                // heard from this word of the unit on
      const u = U[u0 + j], span = h.slice(i, e);
      // the best form, and what separates it from what was heard
      let bestF = u.forms[0], bd = Infinity;
      if (n > 0) for (let q = 0; q < x0; q++) markW(u.wi + q, 'ms');
      const markU = (st, text) => { for (let w = u.wi + x0; w < u.wi + u.n; w++) markW(w, st, text); };
      for (const f of formsAt(u, x0)) { const dd = phDiff(f, span); const c = dd.subs.length + dd.other; if (c < bd) { bd = c; bestF = f; } }
      if (spans && !x0) { const [t0, t1] = gop ? phFrames(G, map, i, e) : [0, 0]; spans.push({ u: u0 + j, i, e, bd, t0, t1 }); }   // (opts.spans: where each unit is in the heard sounds)
      const startEdge = cutStart && n === 0 && i < 3;      // the window may have cut its start
      if (gop && opts.hukm && !x0 && bd <= 2) hold.push(...phHukm(G, map, u, span, i, cutStart));
      if (bd === 0) {
        // heard without its last vowel (a stop — or the model missed a vowel said softly): score the vowels on its frames
        const fv = gop && e < N && !startEdge ? phFinalVowel(G, map, u, span, i, e, log) : null;
        const lastW = u.wi + u.n - 1;                       // (it is the unit's last word's)
        if (u0 + j === U.length - 1) ended = true;
        markU('ok');
        if (fv === UNSURE) { edge.push(lastW); return; }
        if (fv) { markW(lastW, 'wr', fv); return; }
        hits += span.length;
        // at the window's very end without its last vowel: the vowel may be in the next window — no vote yet (these
        // outvoted a wrong last vowel heard a moment later)
        if (e === N && u.forms.some(f => f.length === span.length + 1 && f.startsWith(span) && PH_VOWEL.includes(f.slice(-1))))
          edge.push(lastW);
        return;
      }
      // his own lehja (learned from "I said it right"): only sounds he has said are his → right
      const subs = phSubs(bestF, span, u.forms[0]);
      if (subs && subs.length && opts.lehja && subs.every(x => opts.lehja.has(x.any) || opts.lehja.has(x.here))) {
        if (u0 + j === U.length - 1) ended = true;
        markU('ok'); hits += span.length; return;
      }
      if (subs && subs.length) for (let w = u.wi + x0; w < u.wi + u.n; w++) subsAt[w] = subs;
      if (startEdge && (u.n === 1 || !phWords(u, bestF, x0))) return;
      if (u0 + j === U.length - 1 && e === N) { if (!quiet) return; lastWrong = true; }
      if (gop) {
        // the expected sounds nearly as likely on these frames as what the best guess wrote: the model isn't sure — no vote
        const [t0, t1] = phFrames(G, map, i, e);
        let le = -Infinity; for (const f of formsAt(u, x0)) if (Math.abs(f.length - span.length) <= 4) le = Math.max(le, phViterbi(G, f, t0, t1));
        const lh = phViterbi(G, span, t0, t1);
        if (log) log({ wi: u.wi, kind: 'bad', d: lh - le, span, f: bestF });
        // (not sure: counted right — no vote at all left the word stuck until a later window called it skipped)
        if (lh - le < GOP.doubt && !startEdge) { markU('ok'); hits += span.length; return; }
        if (lh - le >= GOP.sure) for (let w = u.wi + x0; w < u.wi + u.n; w++) { sure[w] = lh - le >= GOP.certain ? 2 : 1; }
      }
      const dd = phDiff(bestF, span);
      const slip = mk && dd.other === 0 && dd.subs.length && dd.subs.every(([a, b]) => phPair(a, b));
      // in a joined unit: only the words the mistake is in — the others were said right
      const ws = u.n > 1 ? phWords(u, bestF, x0) : null;
      if (!ws) { markU(slip ? 'mk' : 'wr', heard ? show(i, e) : ''); return; }
      const m = phMap(bestF, span);
      let cut = startEdge;                                  // (up to the first word heard whole: the window cut it)
      for (const [w, b, x] of ws) {
        let c = 0; for (let k = b; k < x; k++) c += m.bad[k];
        if (!c) { cut = false; markW(w, 'ok'); delete sure[w]; hits += x - b; } else if (cut) delete sure[w]; else markW(w, slip ? 'mk' : 'wr', show(i + m.at[b], i + m.at[x]));
      }
    });
    // the edge unit after the chain (if any) was marked above; statuses before pos are not judged
    const hukm = hold.filter(x => !status[x.wi] || status[x.wi] === 'ok');   // (a wrong or skipped word is a mistake, not a hukm)
    const line = Object.keys(status).map(Number).sort((a, b) => a - b).map(w => [w, status[w], heardAs[w] || '']);   // (what this window heard, word by word)
    for (const k of Object.keys(status)) if (+k < pos) delete status[k];
    return { hukm, beat: gop && opts.hukm ? phBeat(G, map) : null, spans, status, heard: heardAs, subs: subsAt, edge, sure, line, ended, lastWrong, frontier: lastWi, firstWi: firstWi === Infinity ? pos : firstWi, overlap: firstWi < pos || pos === 0, hits, heardN: N };
  }

  // ---------- where in the Quran is he? (auto page, mutashabihat) ----------
  /** quran: site/find.json (per surah, per ayah: the sounds of its words, separated by spaces). Letters that sound alike
   *  are one here: it is about which words, not how they are said. */
  function finder(quran, plain) {                          // plain: letters (site/text.json), not sounds (find.json)
    const words = [], at = [], first = [];                  // every word [sn, an, k]; where its sounds start; first word of each surah's ayat
    let text = '';
    quran.forEach((su, s) => su.forEach((a, x) => { (first[s] = first[s] || []).push(words.length); a.split(' ').forEach((w, k) => { words.push([s + 1, x + 1, k]); at.push(text.length); text += plain ? w : phFold(w); }); }));
    at.push(text.length);
    const wordAt = p => { let lo = 0, hi = words.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (at[m] <= p) lo = m; else hi = m - 1; } return lo; };
    const idx = (sn, an, k) => first[sn - 1][an - 1] + (k || 0);
    /** h somewhere inside text[a..b): {err, from, to} — the whole of h, the least edits */
    function inside(h, a, b) {
      const M = b - a; let prev = new Int32Array(M + 1), ps = new Int32Array(M + 1).map((_, e) => e), cur = new Int32Array(M + 1), cs = new Int32Array(M + 1);
      for (let i = 1; i <= h.length; i++) {
        cur[0] = i; cs[0] = 0;
        for (let e = 1; e <= M; e++) {
          let v = prev[e - 1] + (h[i - 1] === text[a + e - 1] ? 0 : 1), f = ps[e - 1];
          if (prev[e] + 1 < v) { v = prev[e] + 1; f = ps[e]; }
          if (cur[e - 1] + 1 < v) { v = cur[e - 1] + 1; f = cs[e - 1]; }
          cur[e] = v; cs[e] = f;
        }
        [prev, cur] = [cur, prev]; [ps, cs] = [cs, ps];
      }
      let e = 0; for (let x = 1; x <= M; x++) if (prev[x] < prev[e]) e = x;
      return { err: prev[e], from: a + ps[e], to: a + e };
    }
    /** the places these sounds come from, best first: [{err (share of the sounds), from, to (word numbers)}] */
    function locate(h, max, most) {
      if (!plain) h = phFold(phNorm(h)); const N = h.length; if (N < (plain ? 8 : 10)) return [];
      const Gm = plain ? 5 : 7, votes = new Map();
      for (let i = 0; i + Gm <= N; i += 2) {
        const g = h.slice(i, i + Gm); let n = 0;
        for (let p = text.indexOf(g); p >= 0 && n < 400; p = text.indexOf(g, p + 1), n++) { const d = Math.round((p - i) / 5); votes.set(d, (votes.get(d) || 0) + 1); }
      }
      const sum = [...votes].map(([d, v]) => [d, v + (votes.get(d + 1) || 0) + (votes.get(d - 1) || 0)]).sort((x, y) => y[1] - x[1]).slice(0, most ? 3 * most : 40);
      const out = [];
      for (const [d] of sum) {
        const p = d * 5; if (out.some(o => Math.abs(o.p - p) < 25)) continue;
        const r = inside(h, Math.max(0, p - 14), Math.min(text.length, p + N + 14));
        if (r.err / N <= (max || 0.2)) out.push({ p, err: r.err / N, from: wordAt(r.from), to: wordAt(Math.max(r.from, r.to - 1)), a: r.from, b: r.to });
        if (out.length >= (most || 12)) break;
      }
      return out.sort((x, y) => x.err - y.err);
    }
    /** the places these letters / sounds can only be, or can as well be — the most of them that fits anywhere: all, then less.
     *  fromStart: h is all he said (its start counts), else the last seconds of it */
    function places(h, fromStart) {
      if (!plain) h = phFold(phNorm(h));
      const seen = new Set();
      for (const t of fromStart ? [h.slice(0, 110), h.slice(0, 45), h.slice(-45), h.slice(-28), h.slice(-16)] : [h, h.slice(-48), h.slice(-36), h.slice(-26), h.slice(-18)]) {
        if (seen.has(t)) continue; seen.add(t);
        const hits = locate(t, 0.22, 60); if (hits.length) return hits.filter(x => x.err <= hits[0].err + 0.04);
      }
      return [];
    }
    /** the mutashabihat of words w0…w1: every place in the Quran with the same words, or nearly (1 letter in 6): [{from, to, err}] */
    function alike(w0, w1) {
      const h = text.slice(at[w0], at[w1 + 1]); if (h.length < 10 || h.length > 130) return [];
      return locate(h, 0.17, 60).filter(x => x.to < w0 || x.from > w1);
    }
    const sounds = (w0, w1) => text.slice(at[Math.max(0, w0)], at[Math.min(words.length, w1)]);
    /** he should say word w and said `heard` instead: the ayat where the same words before it are followed by what he
     *  said. [{w: that word there, same: how many sounds before it are the same}], the most alike first */
    function similar(w, heard) {
      heard = phFold(phNorm(heard)); const right = sounds(w, w + 1); if (heard.length < 3 || heard === right) return [];
      // (his word may have been written with the next one's or the last one's sounds: a word there equal to it but for 1 in 6)
      const near = (x, y) => lev(x, y) <= Math.floor(Math.max(x.length, y.length) / 6);
      const end = at[w], tail = text.slice(Math.max(0, end - 8), end); if (tail.length < 8) return [];
      const out = [], [sn, an] = words[w];
      // the word before in both: its ending may differ by a joined letter, so the sounds 1 off are looked at too
      const seen = new Set();
      for (const cut of [0, 1, 2]) {
        const g = tail.slice(0, 8 - cut).slice(-6);
        for (let p = text.indexOf(g); p >= 0; p = text.indexOf(g, p + 1)) {
          const v = wordAt(p + g.length + cut), x = Math.abs(at[v] - (p + g.length + cut)) <= 1 ? v : v + 1;
          if (x >= words.length || x === w || seen.has(x) || Math.abs(at[x] - (p + g.length + cut)) > 2) continue; seen.add(x);
          const there = sounds(x, x + 1);
          if (there === right || !near(heard, there) || lev(heard, there) >= lev(heard, right)) continue;
          let same = 0; while (same < 200 && text[at[x] - 1 - same] === text[end - 1 - same]) same++;
          if (same < 8) same = 8;
          out.push({ w: x, same, sn: words[x][0], an: words[x][1], k: words[x][2], far: (words[x][0] === sn ? 0 : 1000) + Math.abs(words[x][1] - an) });
        }
      }
      return out.sort((a, b) => b.same - a.same || a.far - b.far);
    }
    return { locate, places, alike, similar, words, idx, sounds, inside, at, get text() { return text; } };
  }
  const API = { PACE, GOP, finder, phLoose, phFold, HUSAIN, hukmOf, phLp, phNormIdx, phViterbi, phNorm, phUnits, phWords, trackPh, phWithoutPreamble, consistent, unloop, norm, same, sameSound, sameSpelling, words, prep, tokens, confirm, track, tracker, align, assess, decide, isPreamble, preambleLength, withoutPreamble, lev };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.Recite = API;
})(typeof self !== 'undefined' ? self : this);
