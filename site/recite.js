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
   *  feed(pos, words, cutStart) → {pos: new pos, stop: {wi, kind} | null, frontier} */
  function tracker(T, n, opts) {
    let good = {}, bad = {}, passedCount = 0, lastFirst = -1; const heardAs = {}, kindAs = {}, readings = {}, doubted = {};
    return {
      reset() { good = {}; bad = {}; passedCount = 0; },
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
        for (const o of [good, bad, readings, doubted]) for (const k of Object.keys(o)) if (+k >= from) delete o[k];
        passedCount = 0;
      },
      feed(pos, H, cutStart) {
        const res = track(T, pos, H, cutStart, opts);
        if (!res) return { pos, stop: null, frontier: pos - 1, quality: 0 };
        const quality = res.heardN ? res.hits / res.heardN : 0;   // how much of what it heard is in the passage here
        const contiguous = res.firstWi <= pos + 6;
        const okAfter = wi => Object.entries(res.status).some(([x, s2]) => +x > wi && s2 === 'ok');
        for (const [k, st] of Object.entries(res.status)) {
          const wi = +k; if (wi < pos || !contiguous || wi > pos + 15) continue;
          if (st === 'ok') good[wi] = (good[wi] || 0) + 1;
          else if (okAfter(wi) && (wi > pos || res.overlap)) {
            // clear evidence — 3+ right words heard after it in this window — counts twice: stop now, not a window later
            const after = Object.entries(res.status).filter(([x, s2]) => +x > wi && s2 === 'ok').length;
            bad[wi] = (bad[wi] || 0) + (after >= 3 ? 2 : 1); kindAs[wi] = st;
            if (res.heard[wi]) { heardAs[wi] = res.heard[wi]; (readings[wi] = readings[wi] || []).push(res.heard[wi]); }
          }
        }
        const okRun = Object.entries(res.status).filter(([x, st]) => +x >= res.firstWi && st === 'ok').length;
        // the windows resume after pos: just after it (≤6 words on, 3+ right), or — a big skip (an ayah or more) — further
        // on with 4+ right words; twice in a row at about the same place
        const resumes = res.firstWi > pos && ((res.firstWi - pos <= 6 && okRun >= 3) || (res.firstWi - pos <= 40 && okRun >= 4));
        passedCount = resumes && (passedCount === 0 || Math.abs(res.firstWi - lastFirst) <= 4) ? passedCount + (okRun >= 5 ? 2 : 1) : 0;
        lastFirst = resumes ? res.firstWi : -1;
        while (pos < n) {
          const g = good[pos] || 0, b = bad[pos] || 0, passed = passedCount >= 2 && pos < res.firstWi;
          // a tie goes to the reciter once a window heard it right (one window may have mis-split the word)
          if (g > b || (g >= 1 && g >= b)) { pos++; continue; }
          if (b >= 2 || (passed && b >= 1) || (passed && g === 0 && b === 0)) return { pos, stop: { wi: pos, kind: b ? (kindAs[pos] === 'mk' ? 'mk' : heardAs[pos] ? 'wr' : 'ms') : 'ms', heard: heardAs[pos] || '' }, frontier: res.frontier, quality };
          break;
        }
        return { pos, stop: null, frontier: res.frontier, quality, status: res.status };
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

  const API = { consistent, unloop, norm, same, sameSound, sameSpelling, words, prep, tokens, confirm, track, tracker, align, assess, decide, isPreamble, preambleLength, withoutPreamble, lev };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.Recite = API;
})(typeof self !== 'undefined' ? self : this);
