"""The Quran phoneme model (uabbas79/quran-phoneme-w2v-bert, MIT): w2v-BERT 2.0 + CTC, one frame every 40 ms, writing
the sounds recited (letters, short vowels, vowel length) in the muaalem phoneme script that quran_transcript's
phonetizer also writes. One pass over the audio, no word-by-word decoding — fast — and its output can be checked
against the words the reciter should be saying."""
import json, os
import numpy as np

MODEL = 'uabbas79/quran-phoneme-w2v-bert'
SR = 16000


_fe = None


def features_np(x):
    """log-mel features as the model was trained: SeamlessM4TFeatureExtractor's Kaldi-style filter bank, each bin
    normalised with its variance floored at the median bin (as in the model's own inference.py), 2 frames stacked —
    numpy only (with Core ML, PyTorch must not run once the Core ML model is loaded)"""
    global _fe
    from transformers import SeamlessM4TFeatureExtractor
    if _fe is None:
        _fe = SeamlessM4TFeatureExtractor()
    f = _fe._extract_fbank_features(np.asarray(x, dtype=np.float32)).astype(np.float32)
    var = f.var(0, keepdims=True, ddof=1)
    var = np.maximum(var, np.sort(var.ravel())[(var.size - 1) // 2])   # torch.median: the lower middle value
    f = (f - f.mean(0, keepdims=True)) / np.sqrt(var + 1e-7)
    T = len(f) - len(f) % 2
    return f[:T].reshape(1, T // 2, 160).astype(np.float32)


def features(x):
    import torch
    return torch.from_numpy(features_np(x))


def greedy(lp, inv):
    """the phoneme string, and the frame where each phoneme starts"""
    best = lp.argmax(-1)
    out, at, prev = [], [], 0
    for t, k in enumerate(best):
        k = int(k)
        if k and k != prev:
            out.append(inv[k]); at.append(t)
        prev = k
    return ''.join(out), at


class Phonemes:
    def __init__(self, device=None, name=MODEL, half=False):
        import torch
        from transformers import Wav2Vec2BertForCTC
        from huggingface_hub import hf_hub_download
        if device is None:
            device = 'mps' if torch.backends.mps.is_available() else 'cuda' if torch.cuda.is_available() else 'cpu'
        self.torch, self.device, self.name = torch, device, name
        self.dtype = torch.float16 if half and device != 'cpu' else torch.float32
        self.model = Wav2Vec2BertForCTC.from_pretrained(name, token=False).to(device, self.dtype).eval()
        vocab = json.load(open(hf_hub_download(name, 'vocab.json', token=False), encoding='utf-8'))['phonemes']
        self.inv = {i: c for c, i in vocab.items()}
        self.vocab = vocab

    def logprobs(self, audio):
        """[frames, 43] log-probabilities (blank = 0), one frame per 40 ms"""
        torch = self.torch
        f = features(audio).to(self.device, self.dtype)
        with torch.no_grad():
            lg = self.model(input_features=f).logits[0].float()
        return torch.log_softmax(lg, -1).cpu().numpy()

    def greedy(self, lp):
        return greedy(lp, self.inv)


class CoreMLPhonemes:
    """The same model as Apple Core ML, for one fixed window length (fixed: ~3x faster than PyTorch on the Apple GPU —
    on an M1, 8 s: 0.41 s instead of 1.05; 6 s: 0.27 s; a model taking any length is as slow as PyTorch). Converted
    once from the PyTorch model (~2 min) and kept in ~/.cache/tasmi. Shorter audio (the first seconds) is padded in
    front with quiet noise — the sounds differ only at the window's edges."""

    def __init__(self, window=6.0, name=MODEL):
        import coremltools as ct
        from huggingface_hub import hf_hub_download
        self.window, self.name, self.device = window, name, 'coreml'
        vocab = json.load(open(hf_hub_download(name, 'vocab.json', token=False), encoding='utf-8'))['phonemes']
        self.inv = {i: c for c, i in vocab.items()}
        cache = os.path.join(os.path.expanduser('~'), '.cache', 'tasmi')
        path = os.path.join(cache, f"{name.replace('/', '--')}-{window:g}s.mlpackage")
        if not os.path.exists(path):
            os.makedirs(cache, exist_ok=True)
            self._convert(path)
        self.model = ct.models.MLModel(path, compute_units=ct.ComputeUnit.CPU_ONLY)
        self.noise = (np.random.default_rng(0).standard_normal(int(SR * window)) * 0.001).astype(np.float32)

    def _convert(self, path):
        # in a child process: PyTorch and Core ML in turn in one process can crash
        import subprocess, sys
        code = ('import sys; sys.path.insert(0, %r); import phonemes; phonemes._convert(%r, %r, %r)'
                % (os.path.dirname(os.path.abspath(__file__)), self.name, self.window, path))
        print('Making the fast (Core ML) model once — about 2 minutes …', flush=True)
        subprocess.run([sys.executable, '-c', code], check=True)

    def logprobs(self, audio):
        audio = np.asarray(audio, dtype=np.float32)[-int(SR * self.window):]
        n = int(SR * self.window) - len(audio)
        if n > 0:
            audio = np.concatenate([self.noise[:n], audio])
        return self.model.predict({'f': features_np(audio)})['lp'][0]

    def greedy(self, lp):
        return greedy(lp, self.inv)


def _convert(name, window, path):
    import torch
    import coremltools as ct
    from transformers import Wav2Vec2BertForCTC
    try: from torch.jit import trace
    except ImportError: from torch.jit._trace import trace        # (PyTorch 2.16 took the public name away)
    model = Wav2Vec2BertForCTC.from_pretrained(name, token=False).float().eval()

    class Logits(torch.nn.Module):
        def __init__(self, m):
            super().__init__(); self.m = m

        def forward(self, f):
            return torch.log_softmax(self.m(input_features=f).logits, -1)

    f0 = features((np.random.default_rng(0).standard_normal(int(SR * window)) * 0.05).astype(np.float32))
    with torch.no_grad():
        traced = trace(Logits(model).eval(), f0, check_trace=False)
    ml = ct.convert(traced, inputs=[ct.TensorType(name='f', shape=tuple(f0.shape), dtype=np.float32)],
                    outputs=[ct.TensorType(name='lp')], compute_precision=ct.precision.FLOAT16,
                    minimum_deployment_target=ct.target.macOS13, convert_to='mlprogram')
    ml.save(path)
