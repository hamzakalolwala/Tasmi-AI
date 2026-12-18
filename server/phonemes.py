"""The Quran phoneme model (uabbas79/quran-phoneme-w2v-bert, MIT): w2v-BERT 2.0 + CTC, one frame every 40 ms, writing
the sounds recited (letters, short vowels, vowel length) in the muaalem phoneme script that quran_transcript's
phonetizer also writes. One pass over the audio, no word-by-word decoding — fast — and its output can be checked
against the words the reciter should be saying."""
import json
import numpy as np

MODEL = 'uabbas79/quran-phoneme-w2v-bert'
SR = 16000


_fe = None


def features(x):
    """log-mel features as the model was trained: SeamlessM4TFeatureExtractor's Kaldi-style filter bank, each bin
    normalised with its variance floored at the median bin (as in the model's own inference.py), 2 frames stacked"""
    global _fe
    import torch
    from transformers import SeamlessM4TFeatureExtractor
    if _fe is None:
        _fe = SeamlessM4TFeatureExtractor()
    f = torch.from_numpy(_fe._extract_fbank_features(np.asarray(x, dtype=np.float32)).astype(np.float32))
    var = f.var(0, keepdim=True, unbiased=True)
    var = var.clamp(min=float(var.median()))
    f = (f - f.mean(0, keepdim=True)) / torch.sqrt(var + 1e-7)
    T = len(f) - len(f) % 2
    return f[:T].reshape(1, T // 2, 160)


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
        """the phoneme string, and the frame where each phoneme starts"""
        best = lp.argmax(-1)
        out, at, prev = [], [], 0
        for t, k in enumerate(best):
            k = int(k)
            if k and k != prev:
                out.append(self.inv[k]); at.append(t)
            prev = k
        return ''.join(out), at
