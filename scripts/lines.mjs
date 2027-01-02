// site/lines.json: the page and line of every word in the 604-page Madani mushaf (KFGQPC V2 layout, as in QUL).
//   PAGES holds 1.json … 604.json from
//   https://api.quran.com/api/v4/verses/by_page/N?words=true&word_fields=line_number,page_number,char_type_name&per_page=50&mushaf=1
//     node scripts/lines.mjs PAGES site
// Per surah, per ayah: [line id, number of words, line id, …] with line id = page × 16 + line (1–15).
import { readFileSync, writeFileSync } from 'fs';
const [dir, site] = process.argv.slice(2), J = f => JSON.parse(readFileSync(f, 'utf8'));
// two words of ours are one there (بَعۡدَ مَا, إِلۡ يَاسِينَ): the first one's place
const JOINED = { '2:181': 2, '8:6': 3, '13:37': 7, '37:130': 2 };
const at = {};
for (let p = 1; p <= 604; p++) for (const v of J(`${dir}/${p}.json`).verses)
  at[v.verse_key] = v.words.filter(w => w.char_type_name === 'word').map(w => w.page_number * 16 + w.line_number);
const out = []; let last = 0;
for (let s = 1; s <= 114; s++) out.push(J(`${site}/words/${s}.json`).map((a, i) => {
  const key = `${s}:${i + 1}`, l = at[key].slice();
  if (key in JOINED) l.splice(JOINED[key], 0, l[JOINED[key]]);
  if (l.length !== a.d.length) throw new Error(`${key}: ${l.length} words, ours ${a.d.length}`);
  const r = [];
  for (const x of l) {
    if (x < last || x % 16 === 0) throw new Error(`${key}: line goes back`);
    if (r.length && r[r.length - 2] === x) r[r.length - 1]++; else r.push(x, 1);
    last = x;
  }
  return r;
}));
writeFileSync(`${site}/lines.json`, JSON.stringify(out));
