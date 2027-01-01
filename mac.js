/* On a Mac (or any computer) running server/tasmi_server.py: the page is opened from that server
 * (http://localhost:8765). Then the Quran model listens on the computer itself, through its own microphone — no phone.
 * The page records the mic at 16 kHz, and back to back sends what is new to the server, which keeps the last 8 s and
 * answers with what the model heard; that goes to app.js as the same "window" events the Android app sends.
 * Google (the browser's speech recognition) still listens alongside, as on the website.
 * On the website (any computer): the same, with the server on another computer of the same Wi-Fi — its address and token from
 * Settings → "Mac server", or from the link the server prints with --share (#mac=…&key=…). The website is https, so Chrome
 * gives it the microphone; it lets such a page reach http://192.168.… or http://name.local once the reciter clicks Allow. */
(function () {
  'use strict';
  if (window.TasmiNative) return;                                   // the Android app has its own
  const here = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !/[?&]mac=0/.test(location.search) || /[?&]mac=1/.test(location.search);
  // this page comes from the Mac mini itself, over the internet (--host, through a tunnel): its private link has the key
  const hosted = !here && location.protocol === 'https:' && !/\.github\.io$/.test(location.hostname);
  let base = '', key = '';                                           // the server on another computer: its address, its token

  const RATE = 16000, RING = RATE * 16;
  const ring = new Float32Array(RING);
  let written = 0, sentUpTo = -1, live = false, busy = false, timer = null, ctx = null, stream = null, src = null, node = null;
  let gen = 0;                                                       // which opening of the microphone
  let ready = false, model = '', device = '', paused = false, floor = 0, voiceN = 0, voiceWhy = '';
  const session = Math.random().toString(36).slice(2);

  // (a request that fails — the Mac busy just then — is tried again: without an answer the page is left with Google only)
  const ask = n => fetch('health', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), e => {
    if (n >= 4) throw e;
    return new Promise(res => setTimeout(res, 400 * 2 ** n)).then(() => ask(n + 1));
  });
  const use = h => {
    if (!h || !h.ok) return;
    ready = true; model = h.model; device = h.device; voiceN = h.voice || 0; voiceWhy = h.voiceError || '';
    document.documentElement.classList.add('mac');
    window.TasmiMac = api;                                         // only now: a plain web server on localhost is not one
  };

  // ---------- a server on another computer ----------
  const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem('tasmi.' + k)) || ''; localStorage.setItem('tasmi.' + k, JSON.stringify(v)); } catch (e) { return ''; } };
  /** "192.168.1.5:8765 mini.local" → full addresses */
  const addresses = s => String(s || '').split(/[\s,]+/).filter(Boolean).map(a => {
    try { const u = new URL(/^https?:\/\//.test(a) ? a : 'http://' + a); if (u.protocol === 'http:' && !u.port) u.port = 8765; return u; } catch (e) { return null; }
  }).filter(Boolean);
  /** at home: the only addresses Chrome lets an https page reach over http */
  const atHome = u => /^(localhost|\[::1\]|127\.[\d.]+|10\.[\d.]+|192\.168\.[\d.]+|172\.(1[6-9]|2\d|3[01])\.[\d.]+|169\.254\.[\d.]+|[\w-]+\.local)$/i.test(u.hostname);
  /** has he allowed this page to reach devices on his network? granted / denied / prompt / '' (a browser that doesn't ask) */
  async function allowed() {
    for (const name of ['local-network', 'local-network-access']) try { return (await navigator.permissions.query({ name })).state; } catch (e) { /* (named differently in older versions) */ }
    return '';
  }
  /** connect to it: {ok, model, device, ms} or {ok: false, error} (error: a sentence for him) */
  async function connect(list, token) {
    const at = addresses(list); if (!at.length) return { ok: false, error: 'Type the address the Mac mini shows, like http://192.168.1.20:8765' };
    if (at.every(u => u.protocol === 'http:' && !atHome(u))) return { ok: false, error: 'This isn\'t an address on your own Wi-Fi. Use the one the Mac mini shows' };
    const before = at.some(u => u.protocol === 'http:') ? await allowed() : 'granted', t0 = performance.now(), stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), before === 'granted' ? 8000 : 45000);        // (time to answer Chrome's question)
    try {
      const [h, u] = await Promise.any(at.map(async u => {
        const r = await fetch(u.origin + '/health', { cache: 'no-store', signal: stop.signal, headers: { 'X-Tasmi-Token': token } }), h = await r.json();
        if (!h || !h.ok) throw new Error('not Tasmi'); return [h, u];
      }));
      if (h.auth === undefined) return { ok: false, error: 'The Mac mini runs an older Tasmi server. Run the Terminal line there again' };
      if (!h.auth) return { ok: false, error: hosted ? 'This page opens with its private link only. Open the whole link that the Mac mini shows, with the part after #key=' : 'The token is wrong. Use the one the Mac mini shows' };
      base = u.origin + '/'; key = token; sentUpTo = -1; use(h); document.documentElement.classList.add('remote');
      return { ok: true, model: h.model, device: h.device, ms: Math.round(performance.now() - t0) };
    } catch (e) {
      if (hosted) return { ok: false, error: 'The Mac mini doesn\'t answer. Check that it is on, and that Tasmi is still open in its Terminal' };
      return { ok: false, error: await allowed() === 'denied'
        ? 'Chrome isn\'t allowed to reach your Mac mini. Click the icon left of the address at the top, turn on local network access, and reload'
        : 'The Mac mini doesn\'t answer. Check that the Terminal there is still open with --share, and that both computers are on the same Wi-Fi (Chrome must be up to date; Safari can\'t do this)' };
    } finally { clearTimeout(timer); }
  }
  if (here) window.__macTried = ask(0).then(use).catch(() => {});
  else {
    // the link the server printed: kept, and taken out of the address bar (only addresses at home: a link must not send his voice elsewhere)
    const q = new URLSearchParams(location.hash.slice(1)), at = addresses(q.get('mac')).filter(atHome);
    if (at.length) {
      store('serverUrl', at.map(u => u.origin).join(' ')); if (q.get('key')) store('serverToken', q.get('key'));
      history.replaceState(null, '', location.pathname + location.search);
    }
    if (hosted) {
      document.documentElement.classList.add('hosted'); store('serverUrl', location.origin);
      if (q.get('key')) { store('serverToken', q.get('key')); history.replaceState(null, '', location.pathname + location.search); }
    }
    window.TasmiRemote = {
      hosted, connect, connected: () => ready,
      forget() { ready = false; base = key = ''; api.setLive(false); delete window.TasmiMac; document.documentElement.classList.remove('mac', 'remote'); },
    };
    if (window.isSecureContext && store('serverUrl')) window.__macTried = connect(store('serverUrl'), store('serverToken')).then(r => (window.__macSaid = r));
  }

  async function micOn() {
    if (ctx) return true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true } });
      ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: RATE });
      src = ctx.createMediaStreamSource(stream);
      node = ctx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = e => {
        const x = e.inputBuffer.getChannelData(0);
        for (let i = 0; i < x.length; i++) ring[(written + i) % RING] = x[i];
        written += x.length;
      };
      src.connect(node); node.connect(ctx.destination);           // (a ScriptProcessor only runs when connected)
      if (ctx.state === 'suspended') await ctx.resume();
      written = 0; floor = 0; sentUpTo = -1; gen++;
      return true;
    } catch (e) {
      micOff(); report('the microphone could not be opened here (' + (e && e.name || e) + ')');
      return false;
    }
  }
  function micOff() {
    try { if (node) node.disconnect(); if (src) src.disconnect(); } catch (e) {}
    try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { if (ctx) ctx.close(); } catch (e) {}
    ctx = stream = src = node = null;
  }
  function since(from) {                                          // samples from `from` up to now (at most the last 8 s)
    const start = Math.max(from, floor, written - RATE * 8);
    const out = new Int16Array(Math.max(0, written - start));
    for (let i = 0; i < out.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(ring[(start + i) % RING] * 32767)));
    return out;
  }
  function report(error) { if (window.__tasmiServer) window.__tasmiServer({ type: 'server', ok: false, error }); }

  async function tick() {
    timer = null;
    if (!live || busy || !ctx || paused) return schedule(150);
    const at = written, append = sentUpTo >= 0 && at - sentUpTo < RATE * 6;
    const pcm = since(append ? sentUpTo : floor);
    if ((!append && pcm.length <= RATE / 2) || (append && pcm.length < RATE / 4)) return schedule(150);
    busy = true; let wait = 30;                                     // back to back (a check takes ~0.3 s with Core ML)
    const t0 = performance.now(), my = gen;
    try {
      const r = await fetch(base + 'transcribe', {
        method: 'POST', body: pcm.buffer, ...(base ? { signal: AbortSignal.timeout(6000) } : {}),
        headers: { 'Content-Type': 'application/octet-stream', 'X-Tasmi-Session': session, ...(append ? { 'X-Tasmi-Append': '1' } : {}), ...(key ? { 'X-Tasmi-Token': key } : {}) },
      });
      const j = await r.json();
      if (my !== gen || !live) { /* sound from before the microphone was closed */ }
      else if (r.status === 409) { sentUpTo = -1; }
      else if (!r.ok) { sentUpTo = -1; report(j.error || 'HTTP ' + r.status); }
      else {
        sentUpTo = at;
        if (live && !paused && at >= floor && window.__tasmiWindow) window.__tasmiWindow({ type: 'window', text: j.text || '', ...(typeof j.ph === 'string' ? { ph: j.ph } : {}), ...(j.lp ? { lp: j.lp } : {}), ...(j.hv ? { hv: j.hv } : {}), ms: Math.round(performance.now() - t0), full: !!j.full, via: 'server', serverMs: j.ms, model: j.model, sec: j.sec });
      }
    } catch (e) { sentUpTo = -1; wait = 1000; report(base ? 'the Mac mini is not answering' : 'the Tasmi server on this computer is not answering'); }
    busy = false;
    schedule(wait);
  }
  function schedule(ms) { clearTimeout(timer); timer = live ? setTimeout(tick, ms) : null; }

  // what app.js asks of the Android app, for the Quran model
  const api = {
    setLive(on) {
      if (on === live) return;
      live = on;
      if (on) paused = false;
      if (on) micOn().then(ok => { if (ok && live) schedule(300); });
      else { clearTimeout(timer); timer = null; micOff(); }
    },
    /** the right word is being spoken: don't send it (the mic hears the speakers); afterwards start from fresh audio */
    pause(on) { paused = on; if (!on) { floor = written; sentUpTo = -1; } },
    /** the word (sura, ayah, its place in the ayah from 0) in Husain's voice, when his recordings hold it; held: a correction of
     *  ahkam, with the sound the word shares with the next one (v: the browser keeps a clip for a day — not an older cut) */
    voice(sn, an, w, held) {
      if (!voiceN) return null;
      const url = `${base}voice?sn=${sn}&an=${an}&w=${w}${held ? '&h=1' : ''}&v=${window.TASMI_V || ''}`;
      // (from another computer: fetched, an <audio> can't send the token — and an https page may not play from http)
      return base ? fetch(url, { headers: { 'X-Tasmi-Token': key }, signal: AbortSignal.timeout(5000) }).then(r => (r.ok ? r.blob() : null)).then(b => b && URL.createObjectURL(b)) : url;
    },
    modelState() { return ready ? `${base ? 'on the Mac mini' : 'on this computer'}: ${model} (${device})` : 'connecting to this computer'; },
    /** why Husain's voice can't be played on this computer ('' = it can, or was never set up) */
    voiceError: () => voiceWhy,
    ready: () => ready,
  };
})();
