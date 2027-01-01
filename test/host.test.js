// The Mac mini hosting Tasmi on the internet (server --host): the real server behind a stand-in for the tunnel, which, like
// Tailscale Funnel, ends https and hands every visitor over from 127.0.0.1 itself.
const test = require('node:test'), assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), https = require('https');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { timed, windowsOf } = require('./sounds');
const { chromium } = (() => { for (const m of [process.env.PLAYWRIGHT, 'playwright', path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'playwright')]) try { if (m) return require(m); } catch (e) {} })();
const SITE = path.join(__dirname, '..', 'site'), HOST = 'mini.tail1234.ts.net', WEB = `https://${HOST}`;
let dir, tunnel, py, home, door, link, key, browser;

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasmi-host-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=' + HOST, '-keyout', dir + '/k.pem', '-out', dir + '/c.pem'], { stdio: 'ignore' });
  fs.writeFileSync(dir + '/heard', windowsOf(timed(1, 1, 7)).map(w => w.ph).join('\n'));
  home = 41000 + process.pid % 9000; door = home + 9500;
  py = spawn('python3', [path.join(__dirname, 'fake_server.py'), dir + '/heard', '--local', '--port', String(home), '--token', 'abcd1234', '--site', SITE, '--host', WEB, '--host-port', String(door)], { env: { ...process.env, HOME: dir, TRUST_SELF: '1' } });
  let out = ''; py.stdout.on('data', d => out += d); py.stderr.on('data', d => out += d);
  for (let i = 0; i < 100 && !/Ctrl\+C/.test(out); i++) await new Promise(r => setTimeout(r, 100));
  link = (out.match(/https:\/\/\S+#key=\S+/) || [])[0]; assert.ok(link, out); key = link.split('#key=')[1];
  tunnel = https.createServer({ key: fs.readFileSync(dir + '/k.pem'), cert: fs.readFileSync(dir + '/c.pem') }, (q, r) => {
    const o = http.request({ host: '127.0.0.1', port: door, path: q.url, method: q.method, headers: q.headers }, a => { r.writeHead(a.statusCode, a.headers); a.pipe(r); });
    o.on('error', () => { r.writeHead(502); r.end(); }); q.pipe(o);
  });
  await new Promise(r => tunnel.listen(0, '127.0.0.1', r));
  browser = await chromium.launch({ proxy: { server: 'http://127.0.0.1:9', bypass: HOST }, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--host-resolver-rules=MAP ${HOST}:443 127.0.0.1:${tunnel.address().port}`] });
});
test.after(async () => { if (browser) await browser.close(); if (py) py.kill(); if (tunnel) { tunnel.close(); tunnel.closeAllConnections(); } if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
async function open(url) {
  const c = await browser.newContext({ ignoreHTTPSErrors: true, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36' });
  await c.grantPermissions(['microphone'], { origin: WEB });
  const p = await c.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
  await p.addInitScript(() => { class R { start() { setTimeout(() => this.onstart && this.onstart(), 5); } stop() { setTimeout(() => this.onend && this.onend(), 5); } abort() { this.stop(); } } window.webkitSpeechRecognition = window.SpeechRecognition = R; });
  await p.goto(url); await p.waitForFunction(() => window.__app && __app.passage.length); return p;
}

test('the private link: the page comes from the Mac mini, its model follows the recitation, and it is remembered', async () => {
  const p = await open(link.replace('/#', '/?test=1#'));
  await p.waitForFunction(() => !!window.TasmiMac);
  assert.ok(await p.evaluate(() => isSecureContext && gOnly.hidden && location.hash === ''));
  await p.click('#mainBtn'); await p.waitForFunction(() => __app.pos >= 12, null, { timeout: 40000 });
  assert.match(await p.textContent('#status'), /Quran model/); assert.ok(!(await p.evaluate(() => __app.W.some(w => w.everWrong))));
  await p.goto('about:blank'); await p.goto(WEB + '/?test=1'); await p.waitForFunction(() => !!window.TasmiMac);
  assert.deepStrictEqual(p.errs, []); await p.context().close();
});

test('without the key: the page says to open the whole link, and offers nothing that only works at home', async () => {
  const p = await open(WEB + '/?test=1'); await p.waitForFunction(() => window.__macSaid || !gOnly.hidden); await p.waitForTimeout(1500);
  assert.ok(await p.evaluate(() => !window.TasmiMac && !gOnly.hidden));
  assert.ok(!(await p.isVisible('#gConnect')));
  assert.match(await p.evaluate(() => document.body.innerText), /private link/);
  assert.deepStrictEqual(p.errs, []); await p.context().close();
});

test("the internet door trusts nobody without the key, although the tunnel asks from this computer; the home door does", async () => {
  const at = `http://127.0.0.1:${door}`, post = (u, h) => fetch(u + '/transcribe', { method: 'POST', body: new Uint8Array(32000), headers: h || {} });
  assert.ok(key.length >= 20);
  assert.strictEqual((await post(at)).status, 403);
  assert.strictEqual((await post(at, { 'X-Tasmi-Token': 'abcd1234' })).status, 403, "the house's short token doesn't open it");
  assert.strictEqual((await post(at, { 'X-Tasmi-Token': key })).status, 200);
  assert.strictEqual((await fetch(at + '/voice?sn=1&an=1&w=0')).status, 403); assert.strictEqual((await fetch(at + '/voice?sn=1&an=1&w=0&t=abcd1234')).status, 403);
  assert.deepStrictEqual(await (await fetch(at + '/health')).json(), { ok: true, auth: false });
  for (const f of ['/../server/tasmi_server.py', '/%2e%2e/.tasmi-host-key', '/..%2f.tasmi-host-key']) assert.strictEqual(await new Promise(r => http.get({ host: '127.0.0.1', port: door, path: f }, a => { a.resume(); r(a.statusCode); })), 404);
  assert.strictEqual((await post(`http://127.0.0.1:${home}`)).status, 200);
  assert.strictEqual(fs.statSync(dir + '/.tasmi-host-key').mode & 0o777, 0o600);
});

test('run-on-mac.sh --host: opens the tunnel to the internet door only, and says what to do when Tailscale is missing or refuses', () => {
  const sh = fs.readFileSync(path.join(__dirname, '..', 'server', 'run-on-mac.sh'), 'utf8'), bin = dir + '/bin', i = sh.indexOf('mkdir -p "$DIR"');
  fs.mkdirSync(bin); fs.writeFileSync(bin + '/open', '#!/bin/sh\n', { mode: 0o755 });
  const run = ts => { if (ts) fs.writeFileSync(bin + '/tailscale', ts, { mode: 0o755 }); return spawnSync('bash', ['-s', '--', '--host', '--new-key'], { input: sh.slice(0, i) + 'printf "ARG %s\\n" "${ARGS[@]}"\n', env: { ...process.env, PATH: bin + ':/usr/bin:/bin', HOME: dir }, encoding: 'utf8' }); };
  const none = run(); assert.strictEqual(none.status, 1); assert.match(none.stdout, /not installed/);
  const st = `if [ "$1" = status ]; then echo '{"BackendState":"Running","Self":{"DNSName":"${HOST}."}}'; exit 0; fi\n`;
  const ok = run(`#!/bin/sh\n${st}echo "CALLED $*"\n`); assert.strictEqual(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /CALLED funnel --yes --bg 8766\n/); assert.match(ok.stdout, new RegExp(`ARG --new-key\nARG --host\nARG ${WEB}\n`));
  const no = run(`#!/bin/sh\n${st}exit 1\n`); assert.strictEqual(no.status, 1); assert.match(no.stdout, /could not be opened/);
});
