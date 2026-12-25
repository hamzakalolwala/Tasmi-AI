"""Expected sounds of every ayah, for checking a recitation with the Quran phoneme model (server/phonemes.py):
  site/phon/N.json = one entry per ayah: [[n, wasl, alone], ...] one entry per unit — n display words that are recited
  as one unit (usually 1; 2+ when the sounds merge across words: مِنۢ بَيْتِكَ = "مِ۾۾۾بَيتِكَ"), `wasl` the unit's sounds
  inside the ayah recited without a stop, `alone` its sounds recited on its own (starting after a stop: hamzat al-wasl
  said; ending in a stop: no final vowel) — omitted when the same, unless splits follow; then for a unit of 2+ words,
  its sounds with a stop between them, one per place (تَذۡكِرَةٞۖ فَمَن شَآءَ: "تَذكِرَه" + "فَمَںشَااااءَ" — a reciter
  stops at the waqf mark there, while the sounds join the three words in wasl).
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
                # sounds that don't match (a ratio would favour fewer, longer pieces: مَا+فِ | فِى ٱلسَّمَـٰوَٰتِ),
                # and a little for every word or chunk joined to another — one word, one chunk is the rule
                a, b = ''.join(alone[i:i + n]), ''.join(chunks[j:j + m])
                same = sum(x.size for x in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks())
                cost = len(a) + len(b) - 2 * same + 1.5 * (n - 1 + m - 1)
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


def part(words, chunks, lo, hi):
    """the sounds of words[lo:hi] in this recitation of `words` (whose sounds are `chunks`)"""
    return ''.join(''.join(chunks[j:j + m]) for i, n, j, m in units(words, chunks) if lo <= i and i + n <= hi)


def splits(uw, i, n):
    """the unit uw[i:i+n] said with a stop after each of its inner words: the ayah up to there said and stopped, the
    rest started afresh — so the context on the unit's outer sides stays as in the ayah"""
    out = []
    for b in range(i + 1, i + n):
        pre, post = uw[:b], uw[b:]
        out.append(part(pre, ph(' '.join(pre)).split(), i, b) + part(post, ph(' '.join(post)).split(), 0, i + n - b))
    return out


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
            sp = [x for x in dict.fromkeys(splits(uw, i, n)) if x and x != w] if n > 1 else []
            row.append([n, w, alone, *sp] if sp else [n, w] if alone == w else [n, w, alone])
        out.append(row)
    return out


for s in range(first, last + 1):
    data = surah(s)
    with open(os.path.join(site, 'phon', f'{s}.json'), 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print(s, flush=True)
