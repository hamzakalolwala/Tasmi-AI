"""Expected sounds of every ayah, for checking a recitation with the Quran phoneme model (server/phonemes.py):
  site/phon/N.json = one entry per ayah: [[n, wasl, alone], ...] one entry per unit — n display words that are recited
  as one unit (usually 1; 2+ when the sounds merge across words: مِنۢ بَيْتِكَ = "مِ۾۾۾بَيتِكَ"), `wasl` the unit's sounds
  inside the ayah recited without a stop, `alone` its sounds recited on its own (starting after a stop: hamzat al-wasl
  said; ending in a stop: no final vowel) — omitted when the same.
Sounds are quran_transcript's phonetic script (Hafs), the alphabet the phoneme model writes. Display words are
site/words/N.json's, which split the ayah like quran_transcript's Uthmani text.

  python3 -I scripts/phonemes.py SITE_DIR [first_surah last_surah]
"""
import difflib, json, os, sys
from quran_transcript import Aya, quran_phonetizer, MoshafAttributes

M = MoshafAttributes(rewaya='hafs', madd_monfasel_len=4, madd_mottasel_len=4, madd_mottasel_waqf=4, madd_aared_len=2)
site = sys.argv[1]
first, last = (int(sys.argv[2]), int(sys.argv[3])) if len(sys.argv) > 3 else (1, 114)
os.makedirs(os.path.join(site, 'phon'), exist_ok=True)


def ph(text):
    return quran_phonetizer(text, M).phonemes


def units(words, chunks):
    """which consecutive words go with which consecutive chunks of the ayah's sounds: [(first word, n words, first
    chunk, m chunks)] — chunks are the ayah's phonemes split at spaces; one chunk covers 2+ words where the sounds
    merge (idgham), one word gives 2+ chunks when it is said as several (huroof muqatta'at: الٓمٓ = ءَلِف لَاام مِۦۦم)"""
    alone = [ph(w).replace(' ', '') for w in words]
    W, C = len(words), len(chunks)
    INF = float('inf')
    best = [[INF] * (C + 1) for _ in range(W + 1)]
    back = [[None] * (C + 1) for _ in range(W + 1)]
    best[0][0] = 0
    for i in range(W):
        for j in range(C):
            if best[i][j] == INF:
                continue
            for n, m in [(1, 1), (2, 1), (3, 1), (4, 1), (5, 1), (6, 1), (7, 1), (1, 2), (1, 3), (1, 4), (1, 5)]:
                if i + n > W or j + m > C:
                    continue
                cost = 1 - difflib.SequenceMatcher(None, ''.join(alone[i:i + n]), ''.join(chunks[j:j + m])).ratio()
                if best[i][j] + cost < best[i + n][j + m]:
                    best[i + n][j + m] = best[i][j] + cost
                    back[i + n][j + m] = (n, m)
    if best[W][C] == INF:
        raise ValueError(f'cannot split {words} into {chunks}')
    out, i, j = [], W, C
    while i > 0:
        n, m = back[i][j]
        out.append((i - n, n, j - m, m)); i -= n; j -= m
    return out[::-1]


def surah(s):
    words = json.load(open(os.path.join(site, 'words', f'{s}.json'), encoding='utf-8'))
    out = []
    for a, entry in enumerate(words, 1):
        uth = Aya(s, a).get().uthmani
        uw = uth.split()
        if len(uw) != len(entry['d']):
            raise ValueError(f'{s}:{a} word count differs')
        chunks = ph(uth).split()
        row = []
        for i, n, j, m in units(uw, chunks):
            w = ''.join(chunks[j:j + m])
            alone = ph(' '.join(uw[i:i + n])).replace(' ', '')
            row.append([n, w] if alone == w else [n, w, alone])
        out.append(row)
    return out


for s in range(first, last + 1):
    data = surah(s)
    with open(os.path.join(site, 'phon', f'{s}.json'), 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print(s, flush=True)
