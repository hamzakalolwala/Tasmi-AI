"""server/tasmi_server.py itself, only the model replaced: it "hears" the lines of a file, one a check (test/remote.test.js)"""
import os, sys, threading
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'server'))
sys.dont_write_bytecode = True
import types
class _Rng:                                               # (numpy may not be installed: only its noise for the warm-up is asked for)
    def standard_normal(self, n): return self
    def __mul__(self, x): return self
    def astype(self, t): return self
    def tobytes(self): return b''
try: import numpy
except ImportError: sys.modules['numpy'] = types.SimpleNamespace(random=types.SimpleNamespace(default_rng=lambda s: _Rng()))
import tasmi_server as t
heard, sys.argv = open(sys.argv[1], encoding='utf-8').read().split('\n'), sys.argv[:1] + sys.argv[2:]
class Ears:
    kind, name, device, window = 'phonemes', 'fake', 'test', 6.0
    def __init__(self, *a): self.lock, self.n = threading.Lock(), 0
    def transcribe(self, pcm): return ''
    def check(self, pcm):
        ph = heard[min(self.n, len(heard) - 1)]; self.n += 1
        return {'ph': ph, 'lp': None, 'hv': None}
t.SoundEars = Ears
if not os.environ.get('TRUST_SELF'): t.SELF = ()                                              # (the test's browser is "another computer", on the address below)
t.lan_ip = lambda: '192.168.1.20'
t.main()
