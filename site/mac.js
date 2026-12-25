/* On a Mac (or any computer) running server/tasmi_server.py: the page is opened from that server
 * (http://localhost:8765). Then the Quran model listens on the computer itself, through its own microphone — no phone.
 * The page records the mic at 16 kHz, and back to back sends what is new to the server, which keeps the last 8 s and
 * answers with what the model heard; that goes to app.js as the same "window" events the Android app sends.
 * Google (the browser's speech recognition) still listens alongside, as on the website. Elsewhere this file does nothing. */
(function () {
  'use strict';
  if (window.TasmiNative) return;                                   // the Android app has its own
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !/[?&]mac=1/.test(location.search)) return;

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
  window.__macTried = ask(0).then(h => {
    if (!h || !h.ok) return;
    ready = true; model = h.model; device = h.device; voiceN = h.voice || 0; voiceWhy = h.voiceError || '';
    document.documentElement.classList.add('mac');
    window.TasmiMac = api;                                         // only now: a plain web server on localhost is not one
  }).catch(() => {});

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
    busy = true;
    const t0 = performance.now(), my = gen;
    try {
      const r = await fetch('transcribe', {
        method: 'POST', body: pcm.buffer,
        headers: { 'Content-Type': 'application/octet-stream', 'X-Tasmi-Session': session, ...(append ? { 'X-Tasmi-Append': '1' } : {}) },
      });
      const j = await r.json();
      if (my !== gen || !live) { /* sound from before the microphone was closed */ }
      else if (r.status === 409) { sentUpTo = -1; }
      else if (!r.ok) { sentUpTo = -1; report(j.error || 'HTTP ' + r.status); }
      else {
        sentUpTo = at;
        if (live && !paused && at >= floor && window.__tasmiWindow) window.__tasmiWindow({ type: 'window', text: j.text || '', ...(typeof j.ph === 'string' ? { ph: j.ph } : {}), ...(j.lp ? { lp: j.lp } : {}), ...(j.hv ? { hv: j.hv } : {}), ms: Math.round(performance.now() - t0), full: !!j.full, via: 'server', serverMs: j.ms, model: j.model, sec: j.sec });
      }
    } catch (e) { sentUpTo = -1; report('the Tasmi server on this computer is not answering'); }
    busy = false;
    schedule(30);                                                    // back to back (a check takes ~0.3 s with Core ML)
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
    voice: (sn, an, w, held) => voiceN ? `voice?sn=${sn}&an=${an}&w=${w}${held ? '&h=1' : ''}&v=${window.TASMI_V || ''}` : null,
    modelState() { return ready ? `on this computer: ${model} (${device})` : 'connecting to this computer'; },
    /** why Husain's voice can't be played on this computer ('' = it can, or was never set up) */
    voiceError: () => voiceWhy,
    ready: () => ready,
  };
})();
