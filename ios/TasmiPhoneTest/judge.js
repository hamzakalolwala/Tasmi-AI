// What the app does with every check, as on the website: the tracker of recite.js follows the words of al-Mulk.
// (a browser's function that an app doesn't have)
var B64 = {}; 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach(function (c, i) { B64[c] = i; });
if (typeof atob === 'undefined') this.atob = function (s) {
  var out = '', n = 0, bits = 0;
  for (var i = 0; i < s.length && s[i] !== '='; i++) { n = (n << 6 | B64[s[i]]) & 0xffffff; bits += 6; if (bits >= 8) { bits -= 8; out += String.fromCharCode(n >> bits & 255); } }
  return out;
};
var W = JSON.parse(WORDS), PH = JSON.parse(PHON), S = W.map(function (a, i) { return { d: a.d, i: a.i, sn: 67, an: i + 1 }; }), P = [];
S.forEach(function (a, ai) { a.d.forEach(function (_, k) { P.push([ai, k]); }); });
var T = Recite.tokens(S, P), U = Recite.phUnits(S, P, function (s, an) { return PH[an - 1]; }), qt, pos, wi;
function begin(an, k) { pos = P.findIndex(function (p) { return p[0] === an - 1; }); wi = pos + k; qt = Recite.tracker(T, P.length, { ph: U, makharij: true }); }
/** '' = go on, 'caught' = stopped at the mistake, otherwise the word it was wrongly stopped at */
function feed(t, ph, lp, full, clean) {
  var r = qt.feed(pos, ph, full, t, lp); pos = r.pos;
  if (!r.stop) return '';
  var w = r.stop.wi;
  if (!clean && Math.abs(w - wi) <= 1) return 'caught';
  qt.accept(w); pos = w + 1;
  return S[P[w][0]].d[P[w][1]];
}
