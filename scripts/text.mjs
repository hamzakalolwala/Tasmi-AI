// site/text.json: the letters of the whole Quran, word by word, spelled as the word engine compares them (Recite.norm) — so
// the page can tell from what the browser's speech recognition wrote which ayah was recited (the microphone button).
// From site/words: node scripts/text.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const R = createRequire(import.meta.url)('../site/recite.js'), out = [];
for (let sn = 1; sn <= 114; sn++) out.push(JSON.parse(readFileSync(`site/words/${sn}.json`)).map(a => a.d.map((_, k) => [].concat(a.i[k]).map(R.norm).join('')).join(' ')));
writeFileSync('site/text.json', JSON.stringify(out));
