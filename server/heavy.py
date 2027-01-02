"""Thick (mufakham) or thin (muraqqaq) — by ear. The sounds model writes ل and ر the same either way, so this listens to the
sound itself: the mel bands from the ل of Allah to its ه, against the same reciter's own plain a's in the same window (so
the voice, the microphone and the room drop out). Thick pulls the second formant down (louder at 0.7–1.2 kHz, quieter at
1.4–2.2 kHz). Weights: heavy.json, made by scripts/heavy_train.py. numpy only."""
import json, os, re
import numpy as np

SR, HOP, FRAME = 16000, 160, 4            # a frame of the sounds model = 4 hops (40 ms)
PLAIN = re.compile('(?<=[سءبمتنهيكفحع]َ)اا|(?<=[سبمتنهيكفحع])َ(?!ا)')     # a's after thin letters: how his plain a sounds
ALLAH = re.compile('للَا*(?=ه)')


def _mel(n=32, nfft=512):
    f = np.linspace(0, SR / 2, nfft // 2 + 1); m = lambda x: 2595 * np.log10(1 + x / 700)
    e = 700 * (10 ** (np.linspace(m(100), m(5000), n + 2) / 2595) - 1)
    return np.array([np.clip(np.minimum((f - e[i]) / (e[i + 1] - e[i]), (e[i + 2] - f) / (e[i + 2] - e[i + 1])), 0, None) for i in range(n)])


MEL, WIN = _mel(), np.hanning(400)


def bands(x):
    """[10 ms steps, 32] log mel, each step's loudness taken out"""
    if len(x) < 400:
        return np.zeros((0, 32))
    fr = np.lib.stride_tricks.sliding_window_view(x, 400)[::HOP] * WIN
    L = np.log((np.abs(np.fft.rfft(fr, 512)) ** 2) @ MEL.T + 1e-7)
    return L - L.mean(1, keepdims=True)


def _seg(L, a, b):
    a, b = int(a * FRAME), max(int(a * FRAME) + 2, int(b * FRAME))
    return L[a:b].mean(0) if b <= len(L) + 3 and a < len(L) - 1 else None


def places(audio, ph, at, off=0):
    """every Allah in the window: [(frame of its ل, features)]. at: frame of each sound; off: frames before the audio"""
    ms = [m for m in ALLAH.finditer(ph) if m.end() < len(at) and m.start() > 0]
    if not ms:
        return []
    L = bands(np.asarray(audio, dtype=np.float32)); T = lambda i: at[i] - off
    ref = [_seg(L, T(m.start()), T(m.end())) for m in PLAIN.finditer(ph) if m.end() < len(at) and T(m.start()) >= 0]
    ref = [r for r in ref if r is not None]
    if not ref:
        return []
    ref, out = np.mean(ref, 0), []
    for m in ms:
        s, v, e = T(m.start()), T(m.start() + 2), T(m.end())
        if s < 0 or e - s > 60:
            continue
        a, b = _seg(L, s, v), _seg(L, v, e)
        if a is not None and b is not None:
            out.append((int(at[m.start()]), np.concatenate([a - ref, b - ref])))
    return out


class Heavy:
    def __init__(self, path=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'heavy.json')):
        w = json.load(open(path, encoding='utf-8')); self.w, self.b = np.array(w['w']), w['b']

    def __call__(self, audio, ph, at, off=0):
        """[[frame of the ل, how likely it was said thick (0–1)], …]"""
        return [[f, round(float(1 / (1 + np.exp(-(x @ self.w + self.b)))), 3)] for f, x in places(audio, ph, at, off)]
