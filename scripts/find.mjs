// site/find.json: the sounds of the whole Quran, word by word — so the page can tell where in the Quran he is reciting
// (auto page) and which other ayah he slipped into (mutashabihat). From site/phon + site/words: node scripts/find.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const R = createRequire(import.meta.url)('../site/recite.js'), out = [];
for (let sn = 1; sn <= 114; sn++) {
  const W = JSON.parse(readFileSync(`site/words/${sn}.json`)), P = JSON.parse(readFileSync(`site/phon/${sn}.json`));
  out.push(W.map((a, x) => {
    const S = [{ ...a, sn, an: x + 1 }], words = a.d.map(() => '');
    for (const u of R.phUnits(S, a.d.map((_, k) => [0, k]), () => P[x])) {
      const f = u.forms[0];
      // (a unit whose inner words' places aren't known: all of it on its first word)
      if (u.starts) u.starts.forEach((b, i) => { words[u.wi + i] = f.slice(b, u.starts[i + 1]); }); else words[u.wi] = f;
    }
    return words.join(' ');
  }));
}
writeFileSync('site/find.json', JSON.stringify(out));
