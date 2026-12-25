// Timed sounds as the Mac server would send them (ph + per-frame scores), for the ahkam tests.
const fs = require('fs');
const path = require('path');
/** the passage as timed sounds: every letter 3 frames (a short syllable = 6 frames, 0.24 s), held ones as he holds them;
 *  over: {unit index: frames for its held run | (raw) => raw}. → [[letter, first frame]…], total frames, [[first word, first frame] of each unit] */
function timed(sn, a, b, over = {}) {
  const P = JSON.parse(fs.readFileSync(path.join(__dirname, `../site/phon/${sn}.json`)));
  const out = [], units = []; let t = 0, u = 0, w = 0;
  for (let an = a; an <= b; an++) for (const x of P[an - 1]) {
    units.push([w, t]); w += x[0]; const o = over[u++], raw = typeof o === 'function' ? o(x[1]) : x[1];
    if (Array.isArray(o)) { for (const [c, d] of o) { if (c) out.push([c, t]); t += d; } continue; }
    for (let i = 0; i < raw.length;) {
      const c = raw[i]; let n = 1; while (raw[i + n] === c) n++;
      const frames = n < 3 ? 3 * n : typeof o === 'number' ? o : n >= 6 ? 72 : n === 4 && 'اۥۦ'.includes(c) ? (/^[اۥۦ]/.test(raw.slice(i)) && i + n >= raw.length ? 8 : 45) : 21;
      for (let q = 0; q < n; q++) out.push([c, t + Math.round(q * frames / n)]);
      t += frames; i += n;
    }
  }
  return [out, t + 40, units];
}
/** what the server sends for it: 6 s windows, one every 0.3 s → [{t, full, ph, lp}] */
function windowsOf([tl, end]) {
  const V = ' ءبتثجحخدذرزسشصضطظعغفقكلمنهويۦۥاَُِ۪ـٲڇں۾ؙۜ'.split(''); V[29] = 'ا'; V[30] = 'ۦ'; V[31] = 'ۥ';
  const out = [];
  for (let t = 25; t < end; t += 7.5) {
    const f1 = Math.floor(t), f0 = Math.max(0, f1 - 150), T = f1 - f0, bytes = Buffer.alloc(T * 43, 160); let ph = '';
    for (let q = 0; q < T; q++) bytes[q * 43] = 0;
    for (const [c, f] of tl) if (f >= f0 && f < f1) { bytes[(f - f0) * 43] = 160; bytes[(f - f0) * 43 + V.indexOf(c)] = 0; ph += c; }
    out.push({ t: t * 0.04, full: f0 > 0, ph, lp: bytes.toString('base64') });
  }
  return out;
}
/** the same, heard only from this word on (the microphone was off before) */
function fromWord([tl, end, units], w) {
  const f = units.find(u => u[0] >= w)[1];
  return [tl.filter(x => x[1] >= f).map(([c, t]) => [c, t - f]), end - f];
}
module.exports = { timed, windowsOf, fromWord };
