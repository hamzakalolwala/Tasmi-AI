// The website on one computer, the Quran model on another (server --share): the real website address over https, the real
// server on this machine's network address, and Chrome's own rules for a public page that reaches into the home network.
const test = require('node:test'), assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), https = require('https');
const { spawn, execFileSync } = require('child_process');
const { timed, windowsOf } = require('./sounds');
const { chromium } = (() => { for (const m of [process.env.PLAYWRIGHT, 'playwright', path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'playwright')]) try { if (m) return require(m); } catch (e) {} })();
const SITE = path.join(__dirname, '..', 'site'), HOST = 'hamzakalolwala.github.io', WEB = `https://${HOST}/Tasmi-AI/`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.woff2': 'font/woff2', '.css': 'text/css' };
const LAN = { address: '192.168.1.20' };                 // (the browser is told that this is the test server)
let dir, web, py, port, link, browser;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasmi-remote-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=' + HOST, '-keyout', dir + '/k.pem', '-out', dir + '/c.pem'], { stdio: 'ignore' });
  web = https.createServer({ key: fs.readFileSync(dir + '/k.pem'), cert: fs.readFileSync(dir + '/c.pem') }, (q, r) => {
    const f = path.join(SITE, q.url.split('?')[0].replace(/^\/Tasmi-AI\//, '') || 'index.html');
    if (!f.startsWith(SITE) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
  });
  await new Promise(r => web.listen(0, '127.0.0.1', r));
  fs.writeFileSync(dir + '/heard', windowsOf(timed(1, 1, 7)).map(w => w.ph).join('\n'));
  // one word "in his voice" (a tone), cut by a stand-in for ffmpeg
  const n = 8000, wav = Buffer.alloc(44 + 2 * n); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 2 * n, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(6000 * Math.sin(i / 6)), 44 + 2 * i);
  fs.writeFileSync(dir + '/w.wav', wav); fs.writeFileSync(dir + '/ffmpeg', `#!/bin/sh\ncat ${dir}/w.wav\n`, { mode: 0o755 });
  fs.writeFileSync(dir + '/index.json', JSON.stringify({ files: [dir + '/w.wav'], words: { '1:2:1': [0, 0, 0.5] }, held: {} }));
  port = 20000 + process.pid % 20000;
  py = spawn('python3', [path.join(__dirname, 'fake_server.py'), dir + '/heard', '--local', '--share', '--port', String(port), '--token', 'abcd1234', '--voice', dir, '--site', SITE], { env: { ...process.env, PATH: dir + ':' + process.env.PATH } });
  let out = ''; py.stdout.on('data', d => out += d); py.stderr.on('data', d => out += d);
  for (let i = 0; i < 100 && !/Ctrl\+C/.test(out); i++) await new Promise(r => setTimeout(r, 100));
  link = (out.match(/https:\/\/\S+#mac=\S+/) || [])[0]; assert.ok(link, out);
  const own = web.address().port;
  browser = await chromium.launch({ proxy: { server: 'http://127.0.0.1:9', bypass: `${HOST},${LAN.address}` }, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', `--host-resolver-rules=MAP ${HOST}:443 127.0.0.1:${own},MAP ${LAN.address} 127.0.0.1`, `--ip-address-space-overrides=127.0.0.1:${own}=public,127.0.0.1:${port}=local`] });
});
test.after(async () => { if (browser) await browser.close(); if (py) py.kill(); if (web) { web.close(); web.closeAllConnections(); } if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
async function open(url, allow) {
  const c = await browser.newContext({ ignoreHTTPSErrors: true, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36' });
  await c.grantPermissions(['microphone', ...(allow ? ['local-network-access'] : [])], { origin: new URL(url).origin });
  const p = await c.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
  await p.addInitScript(() => { class R { start() { setTimeout(() => this.onstart && this.onstart(), 5); } stop() { setTimeout(() => this.onend && this.onend(), 5); } abort() { this.stop(); } } window.webkitSpeechRecognition = window.SpeechRecognition = R; });
  await p.goto(url); await p.waitForFunction(() => window.__app && __app.passage.length); return p;
}
const said = p => p.evaluate(() => [serverState.textContent, gOnly.hidden, note.textContent, serverErr.textContent, !!window.TasmiMac]);

test("the link the Mac mini prints: the website is connected to it, and its model follows the recitation", async () => {
  assert.match(link, new RegExp(`#mac=http://${LAN.address.replace(/\./g, '\\.')}:${port}&key=abcd1234$`));
  const p = await open(link.replace('Tasmi-AI/#', 'Tasmi-AI/?test=1#'), true);
  await p.waitForFunction(() => /connected ✓/.test(serverState.textContent)).catch(async () => assert.fail(JSON.stringify(await said(p))));
  assert.strictEqual(await p.evaluate(() => location.hash), '', 'the token is out of the address bar');
  assert.ok(await p.evaluate(() => isSecureContext && gOnly.hidden && !!window.TasmiMac));
  await p.click('#mainBtn'); await p.waitForFunction(() => __app.pos >= 12, null, { timeout: 40000 }).catch(async () => assert.fail(JSON.stringify([await said(p), await p.evaluate(() => [__app.pos, document.getElementById('status').textContent])])));
  assert.match(await p.textContent('#status'), /Quran model/); assert.ok(!(await p.evaluate(() => __app.W.some(w => w.everWrong))));
  // a correction in Husain's voice: his word comes from the Mac mini and is played
  await p.click('#mainBtn'); await p.evaluate(() => { window.__played = []; const A = window.Audio; window.Audio = function (u) { const a = new A(u); a.addEventListener('ended', () => __played.push(u.slice(0, 5))); return a; }; });
  await p.evaluate(() => { const i = __app.passage.findIndex(([a, k]) => __app.S[a].an === 2 && k === 1); document.querySelector(`.w[data-i="${i}"]`).click(); });
  await p.click('#wdHear', { timeout: 5000 }); await p.waitForFunction(() => __played[0] === 'blob:', null, { timeout: 8000 });
  // remembered: the plain website next time
  await p.goto('about:blank'); await p.goto(WEB + '?test=1'); await p.waitForFunction(() => /connected ✓/.test(serverState.textContent));
  assert.deepStrictEqual(p.errs, []); await p.context().close();
});

test('typed into the settings: a wrong token, a wrong address, not allowed in Chrome → each said plainly; then it connects', async () => {
  const p = await open(WEB + '?test=1', true); await p.click('#gConnect');
  const go = async (u, t) => { await p.fill('#serverUrl', u); await p.fill('#serverToken', t); await p.click('#serverTest'); await p.waitForFunction(() => /connected/.test(serverState.textContent)); return said(p); };
  assert.match((await go(`${LAN.address}:${port}`, 'nope'))[3], /token is wrong/);
  assert.match((await go(`${LAN.address}:${port + 1}`, 'abcd1234'))[3], /doesn't answer/);
  assert.match((await go('http://example.com:8765', 'abcd1234'))[3], /own Wi-Fi/);
  assert.match((await go(`${LAN.address}:${port}`, 'abcd1234'))[0], /connected ✓/); assert.ok(!(await p.evaluate(() => setDlg.open)));
  assert.deepStrictEqual(p.errs, []); await p.context().close();
  // not allowed in Chrome (he clicked Block): nothing reaches the Mac mini, and he is told where to allow it
  const n = await open(WEB + '?test=1', false), cdp = await browser.newBrowserCDPSession();
  for (const name of ['local-network', 'local-network-access']) await cdp.send('Browser.setPermission', { permission: { name }, setting: 'denied', origin: 'https://' + HOST, browserContextId: (await (await n.context().newCDPSession(n)).send('Target.getTargetInfo')).targetInfo.browserContextId }).catch(() => {});
  await n.click('#gConnect'); await n.fill('#serverUrl', `${LAN.address}:${port}`); await n.fill('#serverToken', 'abcd1234'); await n.click('#serverTest'); await n.waitForFunction(() => /not connected/.test(serverState.textContent));
  assert.match((await said(n))[3], /isn't allowed to reach your Mac mini/); await n.context().close();
  // a link can't send his voice out of the house
  const q = await open(WEB + '?test=1#mac=https://evil.example&key=x', true); assert.strictEqual(await q.evaluate(() => localStorage.getItem('tasmi.serverUrl')), null); await q.context().close();
});

test("the server: other websites and wrong tokens get nothing; the Mac mini's own address says why there is no microphone", async () => {
  const at = `http://${LAN.address}:${port}`, real = `http://127.0.0.1:${port}`, post = h => fetch(real + '/transcribe', { method: 'POST', body: new Uint8Array(32000), headers: h });
  assert.strictEqual((await post({})).status, 403); assert.strictEqual((await post({ 'X-Tasmi-Token': 'abcd12345' })).status, 403); assert.strictEqual((await post({ 'X-Tasmi-Token': 'abcd1234' })).status, 200);
  const cors = async o => (await fetch(real + '/health', { headers: { Origin: o } })).headers.get('access-control-allow-origin');
  assert.deepStrictEqual([await cors('https://' + HOST), await cors('https://evil.example')], ['https://' + HOST, null]);
  assert.strictEqual((await fetch(real + '/voice?sn=1&an=1&w=0')).status, 403);
  const p = await open(at + '/?test=1'); await p.waitForFunction(() => !gOnly.hidden);
  assert.match(await p.innerText('#gOnly'), /never allows the microphone/); assert.strictEqual(await p.getAttribute('#gSite', 'href'), `${WEB}#mac=${encodeURIComponent(at)}`); await p.context().close();
});
