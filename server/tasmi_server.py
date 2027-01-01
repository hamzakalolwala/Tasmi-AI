#!/usr/bin/env python3
"""Tasmi AI server: the Quran model on a computer (Hamza's Mac mini), for the phone app.

The phone keeps recording and, every second, sends the last ~8 s of audio here; this answers with what the model heard.
Everything else (following the recitation, mistakes, makharij) stays in the app — it gets better "ears".

    python3 tasmi_server.py                       # best model, port 8765
    python3 tasmi_server.py --model tarteel-ai/whisper-base-ar-quran --port 8765

POST /transcribe   body: 16 kHz mono 16-bit little-endian PCM (at most 30 s); header X-Tasmi-Token: <token>
                   → {"text": "...", "ms": 312, "model": "..."}
GET  /health       → {"ok": true, "model": "...", "device": "mps"}   (no token needed)
GET  /             → the Tasmi AI page itself (from --site, default ./site): open http://localhost:8765 in Chrome and
                     the model listens through this computer's own microphone (site/mac.js) — no phone needed.
                     Requests from this computer itself need no token.

    python3 tasmi_server.py --local               # this computer only: nothing reachable from the network
    python3 tasmi_server.py --local --host https://mini.….ts.net   # … also for the internet, through a tunnel (Tailscale Funnel)
                                                  # to port 8766: a door of its own, where every request needs the key
    python3 tasmi_server.py --share               # … also for another computer at home: prints a link to the website
                                                  # that connects it here (the website is https, so Chrome gives it the
                                                  # microphone; http://<this Mac's address> never gets it)
"""
import argparse, gzip, json, os, re, secrets, shutil, socket, subprocess, sys, threading, time

# these models are public: never send a saved Hugging Face login (an expired one makes every download fail with 401)
for k in ('HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN'):
    os.environ.pop(k, None)
os.environ['HF_HUB_DISABLE_IMPLICIT_TOKEN'] = '1'
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DEFAULT_MODEL = 'naazimsnh02/whisper-large-v3-turbo-ar-quran'
WINDOW_BYTES = 16000 * 2 * 8                         # the last 8 s are transcribed each time
sessions, sessions_lock = {}, threading.Lock()
HOST_PORT = 8766                                     # the tunnel's end (127.0.0.1 only)
HOST_KEY_FILE = os.path.join(os.path.expanduser('~'), '.tasmi-host-key')
TOKEN_FILE = os.path.join(os.path.expanduser('~'), '.tasmi-server-token')


WEBSITE = 'https://hamzakalolwala.github.io/Tasmi-AI/'
SELF = ('127.0.0.1', '::1')                           # asked from this computer itself: no token needed
ORIGINS = {'https://hamzakalolwala.github.io'}          # the only other page that may ask this server (CORS)


def share_link(port, token):
    """the website, told where this server is: by number and by name (the number can change, some routers don't pass names on)"""
    from urllib.parse import quote
    at = [f'http://{lan_ip()}:{port}']
    try:
        name = subprocess.run(['scutil', '--get', 'LocalHostName'], capture_output=True, text=True, timeout=3).stdout.strip()
        if name: at.append(f'http://{name}.local:{port}')
    except Exception:
        pass
    return f"{WEBSITE}#mac={quote(' '.join(at), safe=':/')}&key={token}"


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1)); return s.getsockname()[0]
    except Exception:
        return '127.0.0.1'
    finally:
        s.close()


# what Whisper writes over silence or noise (learnt from YouTube subtitles), never Quran
PHANTOM = re.compile(r'ترجمة\s+نانسي\s+قنقر|اشتركوا?\s+في\s+القناة|شكرا\s+(لكم\s+)?(على|ل)\s*المشاهدة|نانسي\s+قنقر|موسيقى|\[.*?\]')


def unloop(text):
    """cut a runaway repetition (the model sometimes loops: "ما كانت ما كانت ما كانت …")"""
    w = text.split()
    for n in (1, 2, 3, 4):
        k = 0
        while k + 3 * n <= len(w):
            if w[k:k + n] == w[k + n:k + 2 * n] == w[k + 2 * n:k + 3 * n]:
                j = k + n
                while w[j:j + n] == w[k:k + n]: j += n
                w = w[:k + n] + w[j:]
            k += 1
    return ' '.join(w)


def looping(ids, n0):
    """the generated tokens (after the first n0) end in the same 2–30 tokens three times in a row: the model is stuck
    repeating itself and would go on until the token cap (that took 4.5 s instead of 1.5 s on Hamza's Mac). unloop()
    keeps one copy, so stopping here loses nothing."""
    t = ids[n0:]
    for n in range(2, min(30, len(t) // 3) + 1):
        if t[-n:] == t[-2 * n:-n] == t[-3 * n:-2 * n]:
            return True
    return False


class SoundEars:
    """the Quran phoneme model (phonemes.py): writes the sounds recited; the app checks them against the passage.
    On a Mac with coremltools: the Core ML copy for a fixed window (`window` s, ~3x faster: a check every ~0.3 s on an
    M1 with 6 s); otherwise PyTorch on the last 8 s."""
    kind = 'phonemes'

    def __init__(self, device=None, half=False, window=6.0, coreml=True):
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from phonemes import Phonemes, CoreMLPhonemes, MODEL
        self.p = None
        if coreml and sys.platform == 'darwin' and device in (None, 'coreml'):
            try:
                self.p = CoreMLPhonemes(window)
                self.window = window
            except Exception as e:
                print(f'(Core ML not used: {e} — the slower PyTorch model listens)', flush=True)
        if self.p is None:
            self.p, self.window = Phonemes(device, half=half), 8.0
        self.name, self.device, self.lock = MODEL, self.p.device, threading.Lock()
        self.heavy = None
        try:
            from heavy import Heavy
            self.heavy = Heavy()                          # thick / thin Allah, from the sound itself
        except Exception as e:
            print(f'(thick / thin Allah not checked: {e})', flush=True)
        self.transcribe(b'\x00\x00' * 16000)              # warm up

    def transcribe(self, pcm):
        return self.check(pcm)['ph']

    def check(self, pcm):
        """{ph: the sounds (best guess per frame), lp: every frame's log-probabilities for the app's GOP scoring — base64
        of frames × 43 bytes, each −16·log p (0 = sure … 255 = never)}"""
        import numpy as np, base64
        audio = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0
        audio = audio[-int(16000 * self.window):]
        if len(audio) < 1600 or (float(np.sqrt(np.mean(audio[-16000 * 3:] ** 2))) < 0.004 and float(np.abs(audio).max()) < 0.05):
            return {'ph': '', 'lp': None, 'hv': None}
        with self.lock:
            lp = self.p.logprobs(audio)
        q = np.clip(np.round(-np.asarray(lp, dtype=np.float32) * 16), 0, 255).astype(np.uint8)
        ph, at = self.p.greedy(lp); hv = None
        if self.heavy and 'للَ' in ph:
            try:                                          # (short audio is padded in front: its frames start later)
                hv = self.heavy(audio, ph, at, max(0, len(lp) - round(len(audio) / 640)))
            except Exception:
                pass
        return {'ph': ph, 'lp': base64.b64encode(q.tobytes()).decode(), 'hv': hv}


class Ears:
    kind = 'words'
    """the Quran speech model, loaded once; one request at a time (the GPU is shared)"""

    def __init__(self, name, device=None, context=10, half=False):
        import torch
        from transformers import WhisperForConditionalGeneration, WhisperProcessor
        from transformers.utils import logging as hf_logging
        hf_logging.set_verbosity_error()                    # no warning on every request
        self.torch = torch
        if device is None:
            device = 'mps' if torch.backends.mps.is_available() else 'cuda' if torch.cuda.is_available() else 'cpu'
        self.device = device
        # full precision on Apple GPUs: half precision there can give empty or looping text
        dtype = torch.float16 if half and device in ('mps', 'cuda') else torch.float32
        try:
            self.proc = WhisperProcessor.from_pretrained(name, token=False)
        except Exception:                                   # some fine-tunes ship without the processor files
            self.proc = WhisperProcessor.from_pretrained('openai/whisper-large-v3-turbo', token=False)
        try:                                                # (the argument was renamed between transformers versions)
            m = WhisperForConditionalGeneration.from_pretrained(name, dtype=dtype, token=False)
        except TypeError:
            m = WhisperForConditionalGeneration.from_pretrained(name, torch_dtype=dtype, token=False)
        # the audio is ~8 s, but Whisper pads everything to 30 s: give it a 10 s input instead (its first 500
        # positions) — the same text, the encoder ~3x faster (measured on the phone model: same accuracy)
        self.context = context
        if context and context < 30:
            pos = context * 50
            emb = m.model.encoder.embed_positions
            new = torch.nn.Embedding(pos, emb.weight.shape[1])
            new.weight.data = emb.weight.data[:pos].clone()
            m.model.encoder.embed_positions = new
            m.config.max_source_positions = pos
            fe = self.proc.feature_extractor
            fe.chunk_length, fe.n_samples, fe.nb_max_frames = context, context * 16000, context * 100
        self.model = m.to(device).eval()
        tok = self.proc.tokenizer
        # the start of every transcript: Arabic, transcribe, no timestamps (older fine-tunes reject language=…)
        self.prompt = [tok.convert_tokens_to_ids(t) for t in ('<|startoftranscript|>', '<|ar|>', '<|transcribe|>', '<|notimestamps|>')]
        self.dtype, self.name, self.lock = dtype, name, threading.Lock()
        from transformers import StoppingCriteria, StoppingCriteriaList

        class StopLoop(StoppingCriteria):
            def __init__(self): self.n0 = None
            def __call__(self, input_ids, scores, **kw):
                rows = input_ids.tolist()
                if self.n0 is None: self.n0 = len(rows[0]) - 1
                return torch.tensor([looping(r, self.n0) for r in rows], dtype=torch.bool, device=input_ids.device)
        self.stops = lambda: StoppingCriteriaList([StopLoop()])
        self.transcribe(b'\x00\x00' * 16000)              # warm up (the first call compiles kernels)

    def transcribe(self, pcm):
        import numpy as np
        audio = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0
        audio = audio[-16000 * (self.context or 30):]
        # ~6 tokens a word, ~3 words a second: room for that, no more (a runaway loop can't take seconds)
        cap = int(min(220, 30 + len(audio) / 16000 * 18))
        # silence (the reciter stopped, or finished): nothing to hear — Whisper would make up text ("ترجمة نانسي قنقر")
        if len(audio) and float(np.sqrt(np.mean(audio[-16000 * 3:] ** 2))) < 0.004 and float(np.abs(audio).max()) < 0.05:
            return ''
        with self.lock:
            feats = self.proc(audio, sampling_rate=16000, return_tensors='pt').input_features.to(self.device, self.dtype)
            with self.torch.no_grad():
                try:
                    ids = self.model.generate(feats, language='ar', task='transcribe', max_new_tokens=cap, stopping_criteria=self.stops())
                except ValueError:
                    start = self.torch.tensor([self.prompt], device=self.device)
                    ids = self.model.generate(feats, decoder_input_ids=start, max_new_tokens=cap, stopping_criteria=self.stops())
            text = self.proc.batch_decode(ids, skip_special_tokens=True)[0].strip()
            return unloop(PHANTOM.sub(' ', text)).strip()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--ears', choices=['sounds', 'words'], default=os.environ.get('TASMI_EARS', 'sounds'),
                    help='sounds: the Quran phoneme model (fast; the app checks every sound against the passage) — '
                         'words: a Whisper model writing words (--model)')
    ap.add_argument('--model', default=os.environ.get('TASMI_MODEL', DEFAULT_MODEL))
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--window', type=float, default=6.0, help='sounds model on Core ML: seconds per check (6: ~0.3 s a check on an M1)')
    ap.add_argument('--no-coreml', action='store_true', help='sounds model: PyTorch instead of Core ML')
    ap.add_argument('--device', default=None, help='mps / cuda / cpu (default: the fastest available)')
    ap.add_argument('--context', type=int, default=10, help='seconds of audio the model takes in (Whisper: 30; 10 is ~3x faster)')
    ap.add_argument('--half', action='store_true', help='half precision on the GPU (faster, but can give empty text on Apple GPUs)')
    ap.add_argument('--site', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'site'), help='the Tasmi AI page to serve at /')
    ap.add_argument('--local', action='store_true', help='only this computer (127.0.0.1): no phone, nothing on the network')
    ap.add_argument('--share', action='store_true', help='for another computer on the same Wi-Fi: prints the link to open there')
    ap.add_argument('--host', default='', metavar='URL', help='the https address of the tunnel to this Mac: prints the private link for it')
    ap.add_argument('--host-port', type=int, default=HOST_PORT)
    ap.add_argument('--new-key', action='store_true', help='a new private link: the old one stops working')
    ap.add_argument('--token', default=None, help='the secret the phone sends (default: made once, kept in ~/.tasmi-server-token)')
    ap.add_argument('--voice', default=os.path.join(os.path.expanduser('~'), 'tasmi-voice'),
                    help="Husain's voice for the corrections: the folder voice_align.js wrote index.json to")
    a = ap.parse_args()
    if a.share: a.local = False

    token = a.token
    if not token:
        if os.path.exists(TOKEN_FILE):
            token = open(TOKEN_FILE).read().strip()
        else:
            token = secrets.token_hex(4)                   # short: it is typed into the phone once
            with open(TOKEN_FILE, 'w') as f: f.write(token)
            os.chmod(TOKEN_FILE, 0o600)

    # the key of the private link: long, as anybody on the internet can try
    host_key = ''
    if a.host:
        if os.path.exists(HOST_KEY_FILE) and not a.new_key: host_key = open(HOST_KEY_FILE).read().strip()
        if len(host_key) < 20:
            host_key = secrets.token_urlsafe(18)
            fd = os.open(HOST_KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, 'w') as f: f.write(host_key)

    t0 = time.time()
    if a.ears == 'sounds':
        print('Loading the Quran sounds model …', flush=True)
        ears = SoundEars(a.device, a.half, a.window, not a.no_coreml)
    else:
        print(f'Loading {a.model} …', flush=True)
        ears = Ears(a.model, a.device, a.context, a.half)
    sec = getattr(ears, 'window', 8)
    noise = (__import__('numpy').random.default_rng(1).standard_normal(int(16000 * sec)) * 3000).astype('<i2').tobytes()
    ears.transcribe(noise); t1 = time.time(); ears.transcribe(noise); per = time.time() - t1
    where = {'mps': 'Apple GPU', 'coreml': 'Core ML'}.get(ears.device, ears.device)
    print(f'Ready on {where} in {time.time() - t0:.0f} s — one {sec:g} s check takes {per:.2f} s here.', flush=True)

    # Husain's voice: where each word is said in his recordings (build-voice.sh makes it); a word is cut on request
    voice, voice_why = {}, ''
    ffmpeg = shutil.which('ffmpeg') or next((f for f in ('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg') if os.path.exists(f)), None)
    try:
        voice = json.load(open(os.path.join(a.voice, 'index.json'), encoding='utf-8'))
        # can his recordings really be opened here? (moved, or macOS doesn't let Terminal into Downloads: say it now,
        # instead of the robot voice without a word)
        bad = {}
        for i, f in enumerate(voice['files']):
            try:
                with open(f, 'rb') as fh: fh.read(1)
            except PermissionError: bad[i] = 'macOS does not let Terminal open his recordings (System Settings, Privacy & Security, Files and Folders, Terminal: Downloads)'
            except OSError: bad[i] = f'his recordings are not in {os.path.dirname(f)} any more'
        if not ffmpeg: voice_why = 'ffmpeg is missing (in Terminal: brew install ffmpeg)'
        elif len(bad) == len(voice['files']): voice_why = next(iter(bad.values()), 'no recordings')
        if voice_why: voice = {}; print(f"Husain's voice can't be played: {voice_why}.", flush=True)
        else:
            if bad:
                for m in ('words', 'held'): voice[m] = {k: x for k, x in voice.get(m, {}).items() if x[0] not in bad}
                print(f"({len(bad)} of his recordings can't be opened: {next(iter(bad.values()))})", flush=True)
            print(f"Husain's voice: {len(voice['words'])} words — the corrections are said in his voice.", flush=True)
    except FileNotFoundError:
        print("(Husain's voice is not set up on this computer: server/build-voice.sh)", flush=True)
    except Exception as e:
        print(f"(Husain's voice not loaded: {e})", flush=True)
    clips, clips_lock = {}, threading.Lock()

    def clip(sn, an, w, held=False):
        """the word as a wav (cut from his recording with ffmpeg), or None; held: with the sound it shares with the next word"""
        k = f'{sn}:{an}:{w}'
        x = (held and voice.get('held', {}).get(k)) or voice.get('words', {}).get(k)
        if not x: return None
        key = (sn, an, w, held)
        with clips_lock:
            if key in clips: return clips[key]
        fi, t0, t1 = x[0], x[1], x[2]
        try:
            wav = subprocess.run([ffmpeg, '-v', 'error', '-ss', str(t0), '-t', str(round(t1 - t0, 2)), '-i', voice['files'][fi],
                                  '-af', 'afade=t=in:d=0.03,areverse,afade=t=in:d=0.08,areverse', '-ac', '1', '-ar', '22050', '-f', 'wav', '-'],
                                 check=True, capture_output=True, timeout=10).stdout
        except Exception:
            return None
        with clips_lock:
            if len(clips) > 300: clips.pop(next(iter(clips)))
            clips[key] = wav
        return wav

    packed = {}

    class Handler(BaseHTTPRequestHandler):
        secret, door = token, 'home'
        def _mine(self): return self.client_address[0] in SELF
        def _is(self, x): return secrets.compare_digest(x.encode(), self.secret.encode())
        def _key(self): return self._is(self.headers.get('X-Tasmi-Token', ''))

        def end_headers(self):
            # the website on another computer (or on this one) may read the answers; no other site may
            if self.headers and self.headers.get('Origin') in ORIGINS:
                self.send_header('Access-Control-Allow-Origin', self.headers['Origin']); self.send_header('Vary', 'Origin')
            super().end_headers()

        def do_OPTIONS(self):
            self.send_response(204)
            if self.headers.get('Origin') in ORIGINS:
                self.send_header('Access-Control-Allow-Methods', 'GET, POST')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Tasmi-Token, X-Tasmi-Session, X-Tasmi-Append')
                self.send_header('Access-Control-Max-Age', '7200')
            self.send_header('Content-Length', '0'); self.end_headers()

        def _send(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers(); self.wfile.write(body)

        def do_GET(self):
            if self.path.startswith('/health'):
                auth = self._mine() or self._key()
                if not auth and self.door == 'internet': return self._send(200, {'ok': True, 'auth': False})
                return self._send(200, {'ok': True, 'model': ears.name, 'device': ears.device, 'ears': ears.kind, 'auth': auth,
                                        'voice': len(voice.get('words', {})), 'voiceError': voice_why})
            if self.path.startswith('/voice'):
                # GET /voice?sn=67&an=3&w=2 → the word in Husain's voice (wav; h=1: for a correction of ahkam); token as t= for the phone (an <audio> sends no headers)
                from urllib.parse import urlparse, parse_qs
                q = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                if not self._mine() and not self._key() and not self._is(q.get('t', '')):
                    return self._send(403, {'error': 'wrong token'})
                try:
                    wav = clip(int(q['sn']), int(q['an']), int(q['w']), q.get('h') == '1')
                except (KeyError, ValueError):
                    return self._send(400, {'error': 'sn, an, w'})
                if not wav:
                    return self._send(404, {'error': 'not in the recordings'})
                self.send_response(200)
                self.send_header('Content-Type', 'audio/wav'); self.send_header('Content-Length', str(len(wav)))
                self.send_header('Cache-Control', 'max-age=86400')
                self.end_headers(); self.wfile.write(wav); return
            # the page itself (only files inside the site folder)
            rel = self.path.split('?', 1)[0].split('#', 1)[0].lstrip('/') or 'index.html'
            root = os.path.realpath(a.site)
            f = os.path.realpath(os.path.join(root, rel))
            if not (f == root or f.startswith(root + os.sep)) or not os.path.isfile(f):
                return self._send(404, {'error': 'not found'})
            types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
                     '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'}
            with open(f, 'rb') as fh: body = fh.read()
            small = self.door == 'internet' and os.path.splitext(f)[1] in ('.html', '.js', '.json', '.css', '.svg') and 'gzip' in self.headers.get('Accept-Encoding', '')
            if small:                                     # (a home's upload is slow)
                k = (f, os.path.getmtime(f))
                if k not in packed: packed[k] = gzip.compress(body, 6)
                body = packed[k]
            self.send_response(200)
            if small: self.send_header('Content-Encoding', 'gzip')
            self.send_header('Content-Type', types.get(os.path.splitext(f)[1], 'application/octet-stream'))
            self.send_header('Content-Length', str(len(body))); self.send_header('Cache-Control', 'max-age=604800' if self.door == 'internet' and '?v=' in self.path else 'no-cache')
            self.end_headers(); self.wfile.write(body)

        def do_POST(self):
            if not self.path.startswith('/transcribe'):
                return self._send(404, {'error': 'not found'})
            if not self._mine() and not self._key():
                return self._send(403, {'error': 'wrong token'})
            n = int(self.headers.get('Content-Length') or 0)
            if n <= 0 or n > 16000 * 2 * 31:
                return self._send(400, {'error': 'send 16 kHz 16-bit mono PCM, at most 30 s'})
            pcm = self.rfile.read(n)
            # a session keeps the last 8 s here, so the phone only sends what is new since its last call
            sid, append = self.headers.get('X-Tasmi-Session', ''), self.headers.get('X-Tasmi-Append') == '1'
            if sid:
                with sessions_lock:
                    if append and sid not in sessions:
                        return self._send(409, {'error': 'unknown session: send the whole window'})
                    buf = (sessions.get(sid, b'') if append else b'') + pcm
                    buf = buf[-WINDOW_BYTES:]
                    sessions[sid] = buf
                    while len(sessions) > 32: sessions.pop(next(iter(sessions)))
                pcm = buf
            t0 = time.time()
            if not ears.lock.acquire(timeout=3):
                # still busy with an earlier check after 3 s: the phone has given up on this one — don't queue it
                return self._send(503, {'error': 'busy'})
            ears.lock.release()
            lp = hv = None
            try:
                if ears.kind == 'phonemes':
                    r = ears.check(pcm); text, lp, hv = r['ph'], r['lp'], r['hv']
                else:
                    text = ears.transcribe(pcm)
            except Exception as e:
                return self._send(500, {'error': str(e)})
            ms = int((time.time() - t0) * 1000)
            if ms > 2500:
                print(f'{time.strftime("%H:%M:%S")}  slow check: {ms} ms (is the Mac busy, hot, or asleep?)', flush=True)
            self._send(200, {'text': '' if ears.kind == 'phonemes' else text, 'ph': text if ears.kind == 'phonemes' else None, 'lp': lp, 'hv': hv,
                             'ms': ms, 'model': ears.name,
                             'sec': round(len(pcm) / 32000, 2), 'full': len(pcm) >= 32000 * getattr(ears, 'window', 8) * 0.98})

        def log_message(self, fmt, *args):
            pass                                           # quiet: one request a second

    class Outside(Handler):
        """the door for the internet: the tunnel hands every visitor over as if this Mac itself asked — so nobody is trusted
        here without the key of the private link (the token of the house doesn't open it)"""
        secret, door, timeout = host_key, 'internet', 30
        def _mine(self): return False

        def _key(self):
            ok = bool(host_key) and super()._key()
            if not ok and self.headers.get('X-Tasmi-Token'): time.sleep(1)          # (guessing is slow)
            return ok

    if a.host:
        out = ThreadingHTTPServer(('127.0.0.1', a.host_port), Outside); out.daemon_threads = True
        threading.Thread(target=out.serve_forever, daemon=True).start()
    srv = ThreadingHTTPServer(('127.0.0.1' if a.local else '0.0.0.0', a.port), Handler)
    ip = lan_ip()
    if os.path.isfile(os.path.join(a.site, 'index.html')):
        print(f'\n  On this Mac: open  http://localhost:{a.port}  in Chrome — the model listens through this Mac\'s microphone.')
    if a.host:
        link = f"{a.host.rstrip('/')}/#key={host_key}"
        try: subprocess.run(['pbcopy'], input=link.encode(), check=True, timeout=3); copied = ' (it is copied)'
        except Exception: copied = ''
        print(f'\n  TASMI IS ON THE INTERNET. Your private link{copied}, for Chrome on any computer or phone, on any Wi-Fi:\n\n     {link}\n')
        print('  Only give it to people you trust: whoever has it can use this Mac\'s model and hear the corrections.')
        print('  The first time, the address can take up to 10 minutes to work.')
    if a.local:
        print('\n  (keep this window open — Ctrl+C stops it)\n', flush=True)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
        return
    if a.share:
        link = share_link(a.port, token)
        try: subprocess.run(['pbcopy'], input=link.encode(), check=True, timeout=3); copied = ' (it is copied: just paste it there)'
        except Exception: copied = ''
        print(f'\n  On your other computer, open this link in Chrome{copied}, and click Allow:\n\n     {link}\n')
        print('  If macOS asks whether Python may accept incoming connections: Allow.')
        print('  Keep the link to yourself: with it, a device on your Wi-Fi can use this Mac\'s model.\n')
    print('\n  Or type it in, in Settings → "Mac server":')
    print(f'     Address:  http://{ip}:{a.port}')
    print(f'     Token:    {token}')
    print('\n  (both on the same Wi-Fi; keep this window open — Ctrl+C stops it)\n', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
