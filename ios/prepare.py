"""Makes what the iPhone test app needs and git doesn't hold (ios/TasmiPhoneTest/Data): the Quran sounds model as Core ML,
in full and compressed, and the tables its features are made with.

    python3 -I prepare.py SERVER_DIR SITE_DIR DATA_DIR [--only Full|Small]      (SERVER_DIR: where phonemes.py is)"""
import json, os, shutil, struct, subprocess, sys

WINDOW = 6.0


def front(path):
    """audio → features in two tables, both plain matrix products: M [400 × 514] takes a 25 ms frame (offset removed,
    pre-emphasis, Povey window) to the cosines and sines of its spectrum, MEL [257 × 80] its power to the mel bands"""
    import numpy as np
    from transformers import SeamlessM4TFeatureExtractor
    fe = SeamlessM4TFeatureExtractor()
    x = np.eye(400)
    x = x - x.mean(1, keepdims=True)
    y = x.copy(); y[:, 1:] -= 0.97 * x[:, :-1]; y[:, 0] *= 1 - 0.97
    sp = np.fft.rfft(y * fe.window, 512) * 2 ** 15
    M = np.concatenate([sp.real, sp.imag], 1).astype('<f4')
    mel = np.asarray(fe.mel_filters).astype('<f4')
    assert M.shape == (400, 514) and mel.shape == (257, 80)
    with open(path, 'wb') as f: f.write(M.tobytes()); f.write(mel.tobytes())


def small(src, dst):
    """every weight as one of 256 levels: about half the size"""
    import coremltools as ct
    import coremltools.optimize.coreml as cto
    ml = ct.models.MLModel(src, skip_model_load=True)
    cfg = cto.OptimizationConfig(global_config=cto.OpPalettizerConfig(mode='uniform', nbits=8, weight_threshold=2048))
    cto.palettize_weights(ml, cfg).save(dst)


def main():
    server, site, data = (os.path.abspath(p) for p in sys.argv[1:4])
    only = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else ''
    sys.path.insert(0, server)
    import phonemes
    os.makedirs(data, exist_ok=True)
    for a, b in (('recite.js', 'recite.js'), ('words/67.json', 'words67.json'), ('phon/67.json', 'phon67.json')):
        shutil.copy(os.path.join(site, a), os.path.join(data, b))
    from huggingface_hub import hf_hub_download
    vocab = json.load(open(hf_hub_download(phonemes.MODEL, 'vocab.json', token=False), encoding='utf-8'))['phonemes']
    json.dump({str(i): c for c, i in vocab.items()}, open(os.path.join(data, 'sounds.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    front(os.path.join(data, 'front.bin'))
    # the same file the Mac's server makes and keeps
    cache = os.path.join(os.path.expanduser('~'), '.cache', 'tasmi'); os.makedirs(cache, exist_ok=True)
    full = os.path.join(cache, f"{phonemes.MODEL.replace('/', '--')}-{WINDOW:g}s.mlpackage")
    me = f'import sys; sys.path[:0] = [{server!r}, {os.path.dirname(os.path.abspath(__file__))!r}]; '
    child = lambda code: subprocess.run([sys.executable, '-c', me + code], check=True)      # (each in a process of its own: memory)
    if not os.path.exists(full):
        print('Making the full model (about 2 minutes)…', flush=True)
        tmp = full.replace('.mlpackage', '.part.mlpackage'); shutil.rmtree(tmp, ignore_errors=True)
        child(f'import phonemes; phonemes._convert({phonemes.MODEL!r}, {WINDOW!r}, {tmp!r})'); os.rename(tmp, full)
    for name in ('Full', 'Small'):
        to = os.path.join(data, name + '.mlpackage')
        if only and only != name: shutil.rmtree(to, ignore_errors=True); continue
        if os.path.exists(to): continue
        print(f"Preparing the {'full' if name == 'Full' else 'compressed'} model…", flush=True)
        tmp = to.replace('.mlpackage', '.part.mlpackage'); shutil.rmtree(tmp, ignore_errors=True)
        if name == 'Full': shutil.copytree(full, tmp)
        else: child(f'import prepare; prepare.small({full!r}, {tmp!r})')
        os.rename(tmp, to)
    for n in sorted(os.listdir(data)):
        p = os.path.join(data, n)
        size = os.path.getsize(p) if os.path.isfile(p) else sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(p) for f in fs)
        print(f'  {n}: {size / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
