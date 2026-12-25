"""Husain's voice, step 1: the sounds in each of his recordings, with when each sound is said.

    python3 voice_sounds.py OUT_DIR RECORDING...      (writes OUT_DIR/sounds/<n>.json for each recording, n = its place)

Runs the same sounds model as the server (Core ML on a Mac, ~6 s windows every 4 s: the middle 4 s of each is kept,
where the model hears both sides). A recording already done is skipped, so it can be stopped and run again.
Each output: {"file": path, "dur": seconds, "ph": the sounds, "s": [start s], "e": [end s]} — one start/end per sound."""
import json, os, subprocess, sys, time
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
SR = 16000


def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-'],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def load(window):
    if sys.platform == 'darwin' and not os.environ.get('TASMI_NO_COREML'):
        try:
            from phonemes import CoreMLPhonemes
            return CoreMLPhonemes(window)
        except Exception as e:
            print(f'(Core ML not used: {e})', flush=True)
    from phonemes import Phonemes
    return Phonemes()


def sounds(P, x, window=6.0, margin=1.0):
    """argmax token per frame over the whole recording, then each sound with its first and last frame"""
    W, step = int(window * SR), int((window - 2 * margin) * SR)
    ids, fps = [], None
    for a in range(0, max(1, len(x) - 2 * int(margin * SR)), step):
        seg = x[a:a + W]
        lp = np.asarray(P.logprobs(seg))
        if fps is None: fps = len(lp) / window
        real = min(len(lp), int(round(len(seg) / SR * fps)))   # Core ML pads short audio in front
        lp = lp[len(lp) - real:]
        lo = 0 if a == 0 else int(margin * fps)
        hi = real if a + W >= len(x) else int((window - margin) * fps)
        # frames from lo..hi of this window are frames (a/SR*fps + lo) … of the recording
        start = int(round(a / SR * fps))
        while len(ids) < start + lo: ids.append(0)
        del ids[start + lo:]
        ids.extend(int(k) for k in lp[lo:hi].argmax(-1))
    inv = P.inv
    ph, s, e, prev = [], [], [], 0
    for t, k in enumerate(ids):
        if k and k != prev:
            ph.append(inv[k]); s.append(t / fps); e.append((t + 1) / fps)
        elif k and k == prev:
            e[-1] = (t + 1) / fps
        prev = k
    return ''.join(ph), [round(v, 3) for v in s], [round(v, 3) for v in e]


def main():
    out, files = sys.argv[1], sys.argv[2:]
    os.makedirs(os.path.join(out, 'sounds'), exist_ok=True)
    P = None
    for n, f in enumerate(files):
        dst = os.path.join(out, 'sounds', f'{n:03d}.json')
        if os.path.exists(dst):
            continue
        P = P or load(6.0)
        t0 = time.time()
        x = decode(f)
        ph, s, e = sounds(P, x)
        json.dump({'file': os.path.abspath(f), 'dur': round(len(x) / SR, 2), 'ph': ph, 's': s, 'e': e},
                  open(dst, 'w'), ensure_ascii=False)
        print(f'{n + 1}/{len(files)}  {os.path.basename(f)}: {len(x) / SR / 60:.1f} min in {time.time() - t0:.0f} s',
              flush=True)


if __name__ == '__main__':
    main()
