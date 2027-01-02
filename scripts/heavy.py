#!/usr/bin/env python3
"""site/heavy.json: every ر and every Allah of the Quran, thick (mufakham) or thin (muraqqaq), word by word.
    python3 -I scripts/heavy.py UNITS.json site
UNITS.json: per surah, per ayah, quran-transcript's sifat for each ر / ل: [first word of the unit, words in it, place in
the unit's sounds, letters, 'mofakham' | 'moraqaq'] (tafkheem_or_taqeeq of its phonetizer, Hafs).
Per surah, per ayah: "word" + letters, R thick ر, r thin ر, A thick Allah, a thin Allah — "1R 3rA"."""
import json, re, sys
U = json.load(open(sys.argv[1])); site = sys.argv[2]; out = []; left = 0
bare = lambda w: re.sub(r'[\u064b-\u065f\u0670\u06d6-\u06ed\u0640\u08f0-\u08f2]', '', w)
allah = lambda w: re.match('^[أءآاوفبت]*ٱ?للهم?$', bare(w))
for s, ayat in enumerate(U, 1):
    W = json.load(open(f'{site}/words/{s}.json')); su = []
    for an, r in enumerate(ayat):
        d = W[an]['d']; got = {}
        units = {}
        for w, n, p, c, t in r: units.setdefault((w, n), []).append((c, t == 'mofakham'))
        for (w, n), L in units.items():
            ra = [t for c, t in L if 'ر' in c]; at = [w + k for k in range(n) if w + k < len(d) for _ in range(bare(d[w + k]).count('ر'))]
            if len(at) > len(ra): at = at[len(at) - len(ra):] if len(ra) else []; left += 1     # (a ر melted into the next word's)
            for k, t in zip(at, ra): got.setdefault(k, []).append('R' if t else 'r')
            al = [k for k in range(w, min(len(d), w + n)) if allah(d[k])]
            hv = [t for c, t in L if c == 'للَ' and t]
            for k in al: got.setdefault(k, []).append('A' if hv else 'a')
        su.append(' '.join(f"{k}{''.join(v)}" for k, v in sorted(got.items())))
    out.append(su)
json.dump(out, open(f'{site}/heavy.json', 'w'), separators=(',', ':'))
j = ' '.join(x for s in out for x in s); print({c: j.count(c) for c in 'RrAa'}, 'melted', left)
