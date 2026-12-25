"""Real-voice mistake tests, step 2: what the sounds model hears in each clip, as live (6 s windows every 0.3 s).

    python3 -I windows.py SERVER_DIR cases.json AUDIO_DIR OUT.jsonl      (AUDIO_DIR/<src>.mp3; a clip done is skipped)"""
import base64, hashlib, json, os, subprocess, sys, time
import numpy as np

server, cases, audio, out = sys.argv[1:5]
sys.path.insert(0, server)
from phonemes import CoreMLPhonemes
SR, WIN, STEP = 16000, 6.0, 0.3


def decode(p):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-'], check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def splice(x, cuts, fade=0.01):
    n, y = int(fade * SR), np.zeros(0, np.float32)
    r = np.linspace(0, 1, n, dtype=np.float32)
    for a, b in cuts:
        s = x[int(a * SR):int(b * SR)].copy()
        if len(y) >= n and len(s) >= n:
            y[-n:] = y[-n:] * (1 - r) + s[:n] * r
            s = s[n:]
        y = np.concatenate([y, s])
    return y


C = json.load(open(cases, encoding='utf-8'))
done = sum(1 for _ in open(out, encoding='utf-8')) if os.path.exists(out) else 0
P, src, seen, t0 = CoreMLPhonemes(WIN), {}, {}, time.time()
with open(out, 'a', encoding='utf-8') as f:
    for i, c in enumerate(C[done:], done):
        if c['kind'] == 'clean': seen.clear()
        if c['src'] not in src: src[c['src']] = decode(os.path.join(audio, c['src'] + '.mp3'))
        y, rows, t = splice(src[c['src']], c['cut']), [], 0.9
        while t * SR <= len(y):
            seg = y[max(0, int((t - WIN) * SR)):int(t * SR)]
            if np.sqrt(np.mean(seg[-3 * SR:] ** 2)) < 0.004 and np.abs(seg).max() < 0.05:
                rows.append([round(t, 2), '', None, 0])
            else:
                key = hashlib.sha1(seg.tobytes()).digest()     # (the clips of one word are the same up to the mistake)
                if key not in seen:
                    lp = np.asarray(P.logprobs(seg), dtype=np.float32)
                    q = np.clip(np.round(-lp * 16), 0, 255).astype(np.uint8)
                    seen[key] = P.greedy(lp)[0], base64.b64encode(q.tobytes()).decode()
                rows.append([round(t, 2), *seen[key], int(t > WIN * 0.98)])
            t += STEP
        f.write(json.dumps({**c, 'win': rows}, ensure_ascii=False) + '\n'); f.flush()
        print(f'{i + 1}/{len(C)} {c["kind"]} {c["sn"]}:{c["an"]} ({time.time() - t0:.0f} s)', flush=True)
