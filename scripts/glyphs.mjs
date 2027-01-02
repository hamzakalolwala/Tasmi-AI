// site/glyphs.json: every word (and ayah end) as the glyph the printed Madani mushaf has for it, for the page fonts of the
// King Fahd Complex (QCF V2, V4 = the same with the tajweed colours), which the page loads from quran.com's font server.
//   PAGES holds 1.json … 604.json from
//   https://api.quran.com/api/v4/verses/by_page/N?words=true&word_fields=code_v2,line_number,page_number,char_type_name&per_page=50&mushaf=1
//     node scripts/glyphs.mjs PAGES site PLAIN.json
// PLAIN: [["2:24", 5], …] the words whose coloured drawing in the V4 fonts has ink the plain one doesn't (2,682 words: rings and boxes
// around a stop sign and the like, found by drawing both and comparing) — marked "~", drawn with the V2 font.
// Per surah, per ayah: the codes of its words, then of the ayah's end, separated by "|".
import { readFileSync, writeFileSync } from 'fs';
const [dir, site, plain] = process.argv.slice(2), J = f => JSON.parse(readFileSync(f, 'utf8'));
const JOINED = { '2:181': 2, '8:6': 3, '13:37': 7, '37:130': 2 };   // two words of ours are one there (as in lines.mjs)
const PL = new Set(J(plain).map(x => x.join())); const at = {}, page = {}; let bad = 0;
for (let p = 1; p <= 604; p++) for (const v of J(`${dir}/${p}.json`).verses) { at[v.verse_key] = v.words.map(w => [w.code_v2, w.char_type_name]); page[v.verse_key] = v.words.map(w => w.page_number); }
const L = J(`${site}/lines.json`), out = [];
for (let s = 1; s <= 114; s++) out.push(J(`${site}/words/${s}.json`).map((a, x) => {
  const k = `${s}:${x + 1}`, w = at[k].filter(c => c[1] === 'word').map((c, i) => (PL.has(k + ',' + i) ? '~' : '') + c[0]), e = at[k].filter(c => c[1] === 'end').map(c => c[0]);
  if (JOINED[k] != null) w.splice(JOINED[k] + 1, 0, '');
  if (w.length !== a.d.length || e.length !== 1) { bad++; console.log(k, w.length, a.d.length, e.length); }
  if (L[s - 1][x][0] >> 4 !== page[k][0]) { bad++; console.log('page', k); }
  return [...w, e[0]].join('|');
}));
writeFileSync(`${site}/glyphs.json`, JSON.stringify(out)); console.log(bad ? bad + ' differences' : 'all words match');
