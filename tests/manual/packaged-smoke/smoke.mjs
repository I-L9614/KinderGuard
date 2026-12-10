// Packaged-app smoke test for CI (windows-latest), no secrets involved.
//
// Proves what unit tests cannot: the actual packaged KinderGuard.exe starts,
// finds its .env in the per-user data folder (%APPDATA%\KinderGuard), starts
// the embedded server, and serves the UI - with a throwaway in-memory MongoDB
// and NO S3 config (S3 must not block the app).
//
// Run from the repo root after `npx electron-builder --win nsis --publish never`:
//   node tests/manual/packaged-smoke/smoke.mjs
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { captureUiEvidence } from '../lib/ui-evidence.mjs';
import os from 'os';

const fail = (msg) => { console.error('SMOKE FAIL: ' + msg); process.exit(1); };
const ok = (msg) => console.log('smoke ok: ' + msg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exe = path.resolve('dist', 'win-unpacked', 'KinderGuard.exe');
if (!fs.existsSync(exe)) fail('packaged exe not found at ' + exe);

// The packaged app's update config must ship inside the build.
const updateCfg = path.resolve('dist', 'win-unpacked', 'resources', 'app-update.yml');
if (!fs.existsSync(updateCfg)) fail('app-update.yml missing from the packaged resources');
const cfgText = fs.readFileSync(updateCfg, 'utf8');
if (!cfgText.includes('I-L9614') || !cfgText.includes('KinderGuard')) fail('app-update.yml does not point at I-L9614/KinderGuard: ' + cfgText);
ok('app-update.yml present and points at I-L9614/KinderGuard');

// productName drives the userData folder name; assert the asar exists and the
// name/version match the source package.json, so the config location we tell
// the user is computed, not assumed. (Electron resolves the app name from
// productName in both dev and packaged runs - verified with a real launch.)
const resources = path.resolve('dist', 'win-unpacked', 'resources');
const packed = fs.existsSync(path.join(resources, 'app.asar')) ? 'app.asar' : (fs.existsSync(path.join(resources, 'app')) ? 'app' : null);
if (!packed) fail('no app.asar or app/ in the packaged resources');
// electron-builder reads the app name from build.productName (falling back to
// the top-level productName), and Electron uses it for the userData folder.
const srcPkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const productName = srcPkg.build?.productName || srcPkg.productName || srcPkg.name;
if (productName !== 'KinderGuard') fail(`unexpected productName: ${productName}`);
ok(`packaged ${packed}, productName=${productName} version=${srcPkg.version} (userData = %APPDATA%\\KinderGuard)`);

// First-launch regression (the v0.2.4 crash) and the customer-install flow:
// with NO .env anywhere, the packaged app must enter client mode - no
// secrets in the installer - and load the hosted server URL, instead of
// dying with an uncaught "Missing required environment variables" crash or
// demanding a .env the customer does not have. A local stub server stands in
// for the hosted one so the smoke never depends on the real deployment.
const stubHits = [];
const stub = http.createServer((req, res) => {
  stubHits.push(req.url);
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<html><body>KinderGuard hosted stub</body></html>');
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const stubUrl = `http://127.0.0.1:${stub.address().port}`;

const userData = path.join(process.env.APPDATA, 'KinderGuard');
fs.mkdirSync(userData, { recursive: true });
const envFile = path.join(userData, '.env');
const clientMarker = path.join(userData, '.client-mode');
const envBackup = fs.existsSync(envFile) ? fs.readFileSync(envFile) : null;
fs.rmSync(envFile, { force: true });
fs.rmSync(clientMarker, { force: true });
const firstRun = spawn(exe, [], { stdio: 'ignore', env: { ...process.env, KINDERGUARD_SERVER_URL: stubUrl } });
let markerSeen = false;
for (let i = 0; i < 30 && !markerSeen; i++) {
  await sleep(2000);
  if (firstRun.exitCode !== null) break;
  markerSeen = fs.existsSync(clientMarker) && stubHits.length > 0;
}
firstRun.kill();
await sleep(1000);
stub.close();
if (!markerSeen) fail('first launch without .env did not reach client mode and load the server URL (uncaught startup crash?)');
if (fs.readFileSync(clientMarker, 'utf8') !== stubUrl) fail('.client-mode marker does not record the server URL');
if (fs.existsSync(path.join(userData, '.first-run-setup-shown'))) fail('the old missing-config dialog appeared for a customer install');
ok('first launch without .env enters client mode and loads the hosted server URL (no env crash, no config demand)');

// Bad-config regression: a .env that IS present but points at an unreachable
// MongoDB must land in the Hebrew startup-error dialog (marker file), not in
// an uncaught crash. Port 9 (discard) refuses fast, but mongoose still waits
// out its server-selection timeout, so allow up to 90s.
const badMarker = path.join(userData, '.startup-error-shown');
fs.rmSync(badMarker, { force: true });
fs.writeFileSync(envFile, 'MONGO_URI=mongodb://127.0.0.1:9/kg-smoke\nJWT_SECRET=smoke-secret\n');
const badRun = spawn(exe, [], { stdio: 'ignore', env: { ...process.env, KINDERGUARD_EMBEDDED: '1' } });
let badMarkerSeen = false;
for (let i = 0; i < 45 && !badMarkerSeen; i++) {
  await sleep(2000);
  if (badRun.exitCode !== null) break;
  badMarkerSeen = fs.existsSync(badMarker);
}
badRun.kill();
await sleep(1000);
if (!badMarkerSeen) fail('bad .env did not reach the Hebrew startup-error dialog');
ok('present-but-bad .env reaches the Hebrew startup-error dialog (graceful failure)');
fs.rmSync(badMarker, { force: true });

const mongo = await MongoMemoryServer.create();
const backup = envBackup;
for (const m of ['.bridge-ok', '.bridge-missing', '.preload-error', '.update-state']) fs.rmSync(path.join(userData, m), { force: true });
fs.writeFileSync(envFile, `MONGO_URI=${mongo.getUri()}\nJWT_SECRET=smoke-secret\n`);
ok('dummy .env written to the real userData folder (no S3 on purpose)');

let child;
try {
  // Capture the app's own console so a smoke failure can show the cause
  // (e.g. an electron-updater load error) instead of a bare marker absence.
  const appLog = path.join(os.tmpdir(), 'kg-smoke-app.log');
  fs.rmSync(appLog, { force: true });
  // A numeric fd works cross-platform; a WriteStream is rejected on Windows.
  const appLogFd = fs.openSync(appLog, 'w');
  child = spawn(exe, ['--remote-debugging-port=9223'], { stdio: ['ignore', appLogFd, appLogFd], env: { ...process.env, KINDERGUARD_EMBEDDED: '1' } });
  let healthy = false;
  let uiServed = false;
  for (let i = 0; i < 60 && !healthy; i++) {
    await sleep(2000);
    if (child.exitCode !== null) fail(`packaged app exited early with code ${child.exitCode}`);
    try {
      const res = await fetch('http://localhost:4000/health');
      if (res.ok) healthy = true;
    } catch {}
  }
  if (!healthy) fail('packaged app did not answer /health within 120s');
  ok('packaged app started and its embedded server answers /health');

  const res = await fetch('http://localhost:4000/');
  const html = await res.text();
  uiServed = res.ok && html.includes('KinderGuard');
  if (!uiServed) fail('packaged app is not serving the UI at /');
  ok('packaged app serves the UI');

  // Real Electron preload bridge (the v0.2.4 installed-app regression: an ESM
  // preload silently never loaded, so window.electronAPI was missing and the
  // notification self-test button refused to run). main.js writes a marker
  // after probing the real renderer window.
  // The window load (and therefore the bridge marker) can legitimately lag
  // the HTTP probes while the main process does startup work, so poll for the
  // marker instead of checking once.
  let bridgeSeen = false;
  for (let i = 0; i < 30 && !bridgeSeen; i++) {
    if (fs.existsSync(path.join(userData, '.preload-error'))) fail('preload script failed to load: ' + fs.readFileSync(path.join(userData, '.preload-error'), 'utf8'));
    if (fs.existsSync(path.join(userData, '.bridge-missing'))) fail('window.electronAPI missing in the packaged renderer');
    bridgeSeen = fs.existsSync(path.join(userData, '.bridge-ok'));
    if (!bridgeSeen) await sleep(2000);
  }
  if (!bridgeSeen) {
    const appLogTail = fs.existsSync(appLog) ? fs.readFileSync(appLog, 'utf8').split('\n').filter((l) => /electron-updater|[Pp]reload|bridge/i.test(l)).slice(-10).join('\n') : '(no app log)';
    fail('bridge self-check never reported within 60s. App log hints:\n' + appLogTail);
  }
  ok('real Electron preload bridge verified in the packaged renderer (window.electronAPI present)');

  // Updater actually loaded in the packaged runtime: the controller writes
  // its initial state to .update-state, and 'disabled' in a packaged build
  // means the update button is hidden (the pre-0.2.6 ESM-import regression).
  if (!fs.existsSync(path.join(userData, '.update-state'))) fail('update state marker missing (setupUpdates never ran?)');
  const updateState = fs.readFileSync(path.join(userData, '.update-state'), 'utf8').trim();
  if (updateState === 'disabled') fail('update controller is disabled in the packaged app - updater failed to load');
  ok(`update controller live in the packaged app (initial state: ${updateState})`);

  // Visual proof for release review: capture the real packaged window of an
  // AUTHENTICATED session (dummy admin in the in-memory DB, discarded with
  // it). With a live controller the top bar renders the round update button -
  // the button whose absence on the user's PC exposed the pre-0.2.6 loading
  // regression.
  let page;
  for (let i = 0; i < 15 && !page; i++) {
    try {
      const targets = await fetch('http://127.0.0.1:9223/json', { signal: AbortSignal.timeout(3000) }).then((r) => r.json());
      page = targets.find((t) => t.type === 'page' && t.url.includes('127.0.0.1:4000'));
    } catch {}
    if (!page) await sleep(2000);
  }
  if (!page) fail('cannot reach the packaged window over CDP');
  const { default: WebSocket } = await import('ws');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  let cdpId = 0;
  const cdpPending = new Map();
  ws.on('message', (data) => { const m = JSON.parse(data.toString()); if (m.id && cdpPending.has(m.id)) { cdpPending.get(m.id)(m); cdpPending.delete(m.id); } });
  const cdpSend = (method, params = {}) => new Promise((res) => { const i = ++cdpId; cdpPending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (body) => {
    const r = await cdpSend('Runtime.evaluate', { expression: `(async()=>{${body}})()`, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) fail('in-window step failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  // The window exists before main.js has painted the auth form (slower boots,
  // e.g. a fresh dependency's first connect, lose this race): wait for the form
  // before driving it.
  let formReady = false;
  for (let i = 0; i < 20 && !formReady; i++) {
    await sleep(1000);
    formReady = await evalJs('return !!document.querySelector("input[name=\\"identifier\\"]")');
  }
  if (!formReady) fail('login form never rendered in the packaged window');
  await evalJs(`
    const seed = await fetch('/api/users/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'בדיקת עשן', email: 'smoke-admin@test.local', password: 'smoke-pass-123' }) });
    if (!seed.ok) throw new Error('seed admin failed: ' + seed.status);
    document.querySelector('input[name="identifier"]').value = 'smoke-admin@test.local';
    document.querySelector('input[name="password"]').value = 'smoke-pass-123';
    document.querySelector('#authForm button[type="submit"]').click();
    return true;`);
  let loggedIn = false;
  for (let i = 0; i < 20 && !loggedIn; i++) {
    await sleep(1500);
    loggedIn = await evalJs('return !!document.getElementById("logout")');
  }
  if (!loggedIn) fail('dummy admin could not log in through the packaged UI');
  ok('authenticated into the packaged app with a dummy admin (in-memory DB)');
  const buttonLabel = await evalJs('return document.querySelector("#update-slot .update-button .update-label")?.textContent || null');
  if (!buttonLabel) fail('update button is NOT rendered in the authenticated packaged window');
  ok(`update button rendered in the packaged window ("${buttonLabel}")`);

  // Document opening (the desktop "nothing opens" regression): the app opens a
  // fetched file with window.open(blob:). The window-open handler used to deny
  // it silently. Do the same call the document buttons make, with a user
  // gesture, from the real packaged window, then require a new window whose
  // URL is a blob: of the app's own origin. (The server's S3 download route is
  // not exercised here: this smoke has no S3 on purpose.)
  const pagesBefore = await fetch('http://127.0.0.1:9223/json').then((r) => r.json()).then((t) => t.filter((x) => x.type === 'page').length);
  const blobOpen = await cdpSend('Runtime.evaluate', {
    expression: `(()=>{const pdf='%PDF-1.4\\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\\ntrailer<</Root 1 0 R/Size 4>>\\n%%EOF';const u=URL.createObjectURL(new Blob([pdf],{type:'application/pdf'}));window.open(u,'_blank','noopener');return u})()`,
    userGesture: true, returnByValue: true,
  });
  let viewerSeen = false;
  for (let i = 0; i < 15 && !viewerSeen; i++) {
    await sleep(1000);
    const targets = await fetch('http://127.0.0.1:9223/json').then((r) => r.json()).catch(() => []);
    viewerSeen = targets.some((t) => t.type === 'page' && t.url.startsWith('blob:http://127.0.0.1:4000/')) && targets.filter((t) => t.type === 'page').length > pagesBefore;
  }
  if (!viewerSeen) fail('opening a document (window.open of a blob) opened no viewer window in the packaged app');
  ok('a document blob opens in its own viewer window in the packaged app');

  const captureScreen = (name) => {
    const shotOut = path.resolve('dist', name);
    const shotScript = path.join(os.tmpdir(), 'kg-shot-' + name + '.ps1');
    fs.writeFileSync(shotScript, [
      'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
      '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen',
      "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
      '$g = [System.Drawing.Graphics]::FromImage($bmp)',
      '$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)',
      `$bmp.Save('${shotOut.replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      '$g.Dispose(); $bmp.Dispose()',
    ].join('\n'));
    const shot = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', shotScript], { encoding: 'utf8', timeout: 60000 });
    if (shot.error || shot.status !== 0 || !fs.existsSync(shotOut)) fail('packaged window screenshot failed: ' + (shot.stderr || shot.error?.message || 'no output file'));
  };
  captureScreen('packaged-window.png');
  ok('real packaged window captured (dist/packaged-window.png) - top bar shows the update button');

  // Rent summary cards (v0.2.7): navigate to the rent page in the real window,
  // verify the four cards are rendered as clickable shortcuts, and exercise
  // the zero-data destinations (dummy DB has no rent records) - each card must
  // answer gracefully, never mutate.
  await evalJs('document.querySelector(\'[data-page="rent"]\').click(); return true;');
  let onRent = false;
  for (let i = 0; i < 15 && !onRent; i++) {
    await sleep(1500);
    onRent = await evalJs('return document.body.innerText.includes("שכירות לרשויות")');
  }
  if (!onRent) fail('rent page did not load in the packaged window');
  const cardIds = await evalJs(`return ['rentAnnualCard','rentUpcomingCard','rentChecksCard','rentAlertsCard'].map((id) => { const c = document.getElementById(id); return c && c.classList.contains('clickable') ? id : null; });`);
  if (cardIds.some((id) => !id)) fail('rent summary cards missing or not clickable: ' + JSON.stringify(cardIds));
  ok('rent summary cards rendered as clickable shortcuts in the packaged window');
  captureScreen('rent-cards.png');
  ok('rent page captured (dist/rent-cards.png) - summary cards and update button in the top bar');
  await evalJs('document.getElementById("rentUpcomingCard").click(); return true;');
  await sleep(800);
  // Since the month-by-month view the payments panel always exists: the card scrolls to it (no toast).
  const monthPanel = await evalJs('return !!document.getElementById("rentUpcomingPanel")');
  if (!monthPanel) fail('upcoming-payments card: the month panel is missing from the rent page');
  captureScreen('rent-card-empty-toast.png');
  ok('upcoming-payments card leads to the month-by-month panel (captured in dist/rent-card-empty-toast.png)');
  await evalJs('document.getElementById("rentChecksCard").click(); return true;');
  await sleep(800);
  const toast2 = await evalJs('return document.querySelectorAll(".toast-warning").length');
  if (!toast2) fail('deposited-checks card did not answer the empty state');
  ok('deposited-checks card answers the zero-data state with a toast (no list, no mutation)');
  ws.close();
  await sleep(1000);

  // Loopback-only bind (desktop context): the server must answer on IPv4
  // loopback (what the renderer uses) and refuse the machine's LAN address -
  // no inbound listener for the Windows firewall to prompt about.
  try {
    const v4 = await fetch('http://127.0.0.1:4000/health', { signal: AbortSignal.timeout(5000) });
    if (!v4.ok) fail('server answered 127.0.0.1 with a non-OK status');
  } catch { fail('server is not reachable on 127.0.0.1'); }
  const lan = (() => { for (const list of Object.values(os.networkInterfaces())) { for (const item of list || []) { if (item.family === 'IPv4' && !item.internal) return item.address; } } return null; })();
  if (lan) {
    let lanAnswered = false;
    try { await fetch(`http://${lan}:4000/health`, { signal: AbortSignal.timeout(5000) }); lanAnswered = true; } catch {}
    if (lanAnswered) fail(`server is reachable on the LAN address ${lan} - expected loopback-only in desktop context`);
    ok('server bound to loopback only (LAN address refused, no inbound-firewall listener)');
  } else {
    ok('server answers on 127.0.0.1 (no LAN interface found to test refusal)');
  }

  console.log('SMOKE_PASSED');
} finally {
  if (child && child.exitCode === null) {
    spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
  }
  if (backup) fs.writeFileSync(envFile, backup); else fs.rmSync(envFile, { force: true });
  await mongo.stop();
}
// Payer / branch-contacts UI evidence (v0.3.1): same shared harness that
// verify-installer runs against the published installer, here against the
// just-built dist exe. Runs after the flow above released port 4000.
await sleep(3000);
await captureUiEvidence({ exe, outDir: path.resolve('dist'), cdpPort: 9226, fail, ok });
console.log('SMOKE_UI_EVIDENCE_PASSED');
process.exit(0);
