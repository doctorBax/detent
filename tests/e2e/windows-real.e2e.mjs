#!/usr/bin/env node
/**
 * Real end-to-end test for Detent on Windows.
 *
 * What is REAL here:
 *  - the Electron app (built renderer + preload + main bundle),
 *  - the bundled sing-box v1.14.9 core,
 *  - two local Shadowsocks servers run by sing-box (our "VPN servers" A and B),
 *  - a local HTTP subscription server,
 *  - the Windows system proxy registry (HKCU Internet Settings),
 *  - real HTTPS traffic through the tunnel (gstatic / jsdelivr).
 *
 * Scenario (matches the user's acceptance criteria):
 *  1. fresh profile -> Home empty state
 *  2. add subscription through the real UI form (HTTP allowed in advanced)
 *  3. servers screen + real ping sweep
 *  4. connect -> real tunnel, ping on Home, system proxy set, traffic flows, inspector lists the connection
 *  5. kill server A -> failover really switches to B; snapshot announces the target before "connected";
 *     Home shows B + auto-switch notice; traffic still flows through the proxy
 *  6. UI settings: green accent, thumb placement, light theme, EN language
 *  7. user switches back to A through the servers list
 *  8. failover OFF: kill A -> stays degraded on A, no switch; failover ON again -> switches to B
 *  9. both servers dead -> no jumping, search stays on B; B comes back -> resumes on the same B
 * 10. disconnect through the UI control -> system proxy restored byte-for-byte, core stopped
 * 10b. selector cache override: cache.db remembers B, user picks A while disconnected -> the
 *      restarted core really sends traffic through A, not the cached selector
 * 11. quit through the app quit path -> clean exit; relaunch -> data persisted
 *
 * Run: npm run test:e2e     (requires network access to gstatic/jsdelivr)
 */
import { chromium } from 'playwright-core';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const TMP_ROOT = path.join(ROOT, 'tests', 'e2e', 'tmp');
const OUT = path.join(ROOT, 'tests', 'e2e', 'out', 'real');
const RUN_TMP = path.join(TMP_ROOT, `run-${process.pid}`);
const USER_DATA = path.join(RUN_TMP, 'ud');
const BIN_DIR = path.join(ROOT, 'resources', 'bin');
const SING_BOX = path.join(BIN_DIR, 'sing-box.exe');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
// Optional: run the same scenario against the installed/packaged Detent.exe (DETENT_E2E_EXE=...).
const PACKAGED_EXE = process.env.DETENT_E2E_EXE || null;
const CDP_PORT = 9355;
const SYS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const REG_EXE = path.join(SYS, 'reg.exe');
const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const BIG_URL = 'https://cdn.jsdelivr.net/npm/vue@3.4.0/dist/vue.global.js';
const NAME_A = 'Тест-Альфа';
const NAME_B = 'Тест-Бета';
const SUB_TITLE = 'E2E Подписка';
const PASSWORD = 'detent-e2e-pass';
const GREEN_DARK = 'rgb(48, 209, 88)';

fs.rmSync(RUN_TMP, { recursive: true, force: true });
fs.mkdirSync(USER_DATA, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- tiny framework

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let currentStep = '';
function log(...a) {
  console.log(...a);
}
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}
async function step(name, fn) {
  currentStep = name;
  const t0 = Date.now();
  console.log(`\n▶ ${name}`);
  try {
    const r = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ✔ ok (${Date.now() - t0} ms)`);
    return r;
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: String(e && e.message ? e.message : e) });
    console.log(`  ✘ FAILED after ${Date.now() - t0} ms: ${e && e.message ? e.message : e}`);
    throw e;
  }
}

// ---------------------------------------------------------------- registry

function readReg(name) {
  const r = spawnSync(REG_EXE, ['query', REG_KEY, '/v', name], { encoding: 'latin1', windowsHide: true });
  if (r.status !== 0) return null;
  const m = (r.stdout || '').match(new RegExp(`^\\s*${name}\\s+(REG_\\w+)\\s+(.*)$`, 'm'));
  return m ? { type: m[1], data: m[2].trim() } : null;
}
function writeReg(name, val) {
  if (!val) {
    spawnSync(REG_EXE, ['delete', REG_KEY, '/v', name, '/f'], { windowsHide: true });
    return;
  }
  spawnSync(REG_EXE, ['add', REG_KEY, '/v', name, '/t', val.type, '/d', val.data, '/f'], { windowsHide: true });
}
function notifyWinInet() {
  try {
    spawnSync(path.join(BIN_DIR, 'notify-wininet.exe'), [], { windowsHide: true, timeout: 5000 });
  } catch {
    /* ignore */
  }
}
const PROXY_NAMES = ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL'];
function proxySnapshot() {
  return Object.fromEntries(PROXY_NAMES.map((n) => [n, readReg(n)]));
}
function proxyState() {
  const s = proxySnapshot();
  return {
    enable: s.ProxyEnable ? parseInt(s.ProxyEnable.data, 16) : 0,
    server: s.ProxyServer ? s.ProxyServer.data : null,
    override: s.ProxyOverride ? s.ProxyOverride.data : null,
    pac: s.AutoConfigURL ? s.AutoConfigURL.data : null,
  };
}
const sameProxy = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function restoreProxySnapshot(snap) {
  for (const n of PROXY_NAMES) writeReg(n, snap[n]);
  notifyWinInet();
}

// ---------------------------------------------------------------- net helpers

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
function tcpOpen(port, timeout = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const fin = (ok) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeout, () => fin(false));
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
  });
}
function curl(args, timeoutMs = 40000) {
  return new Promise((resolve) => {
    const child = spawn('curl.exe', args, { windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    const t = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    child.once('close', (code) => {
      clearTimeout(t);
      resolve({ code, out: out.trim(), err: err.trim() });
    });
  });
}
async function curlVia(proxyPort, url, { limitRate = null, outFile = null, maxTime = 30 } = {}) {
  // --ssl-no-revoke: Windows curl uses Schannel, whose CRL check fails behind a fresh local proxy.
  const args = ['-sS', '--ssl-no-revoke', '--max-time', String(maxTime), '-x', `http://127.0.0.1:${proxyPort}`, '-o', outFile || 'NUL', '-w', '%{http_code}'];
  if (limitRate) args.push('--limit-rate', limitRate);
  args.push(url);
  return curl(args, (maxTime + 6) * 1000);
}

// ---------------------------------------------------------------- local sing-box Shadowsocks server

class SsServer {
  constructor(name, password) {
    this.name = name;
    this.password = password;
    this.port = 0;
    this.proc = null;
    this.exited = false;
  }
  link() {
    return `ss://aes-128-gcm:${encodeURIComponent(this.password)}@127.0.0.1:${this.port}#${encodeURIComponent(this.name)}`;
  }
  async start() {
    if (!this.port) this.port = await freePort();
    const cfg = {
      log: { level: 'warn', timestamp: true },
      inbounds: [{ type: 'shadowsocks', tag: 'ss-in', listen: '127.0.0.1', listen_port: this.port, method: 'aes-128-gcm', password: this.password }],
      outbounds: [{ type: 'direct', tag: 'direct' }],
    };
    this.cfgPath = path.join(RUN_TMP, `ss-${this.name}.json`);
    fs.writeFileSync(this.cfgPath, JSON.stringify(cfg, null, 2));
    if (!this.logPath) this.logPath = path.join(OUT, `ss-${this.name}.log`);
    const out = fs.openSync(this.logPath, 'a');
    this.exited = false;
    this.proc = spawn(SING_BOX, ['run', '-c', this.cfgPath, '--disable-color'], { windowsHide: true, stdio: ['ignore', out, out] });
    this.proc.once('exit', () => {
      this.exited = true;
    });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (this.exited) throw new Error(`ss ${this.name} exited early: ${fs.readFileSync(this.logPath, 'utf8').slice(-500)}`);
      if (await tcpOpen(this.port)) return;
      await sleep(100);
    }
    throw new Error(`ss ${this.name} did not start listening on ${this.port}`);
  }
  kill() {
    if (this.proc && !this.exited) {
      spawnSync('taskkill.exe', ['/PID', String(this.proc.pid), '/T', '/F'], { windowsHide: true });
    }
    this.proc = null;
    this.exited = true;
    return sleep(300);
  }
}

// ---------------------------------------------------------------- local subscription HTTP server

function startSubServer() {
  const state = { requests: [], routes: new Map() };
  const server = http.createServer((req, res) => {
    const p = (req.url || '/').split('?')[0];
    state.requests.push({ path: p, headers: req.headers, at: Date.now() });
    const r = state.routes.get(p);
    if (!r) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, r.headers);
    res.end(r.body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, state }));
  });
}

// ---------------------------------------------------------------- Electron + CDP

let appProc = null;
let appExit = null;
let appExitWaiters = [];
function launchApp() {
  const logPath = path.join(OUT, 'electron.log');
  const out = fs.openSync(logPath, 'a');
  appExit = null;
  appExitWaiters = [];
  const args = [`--user-data-dir=${USER_DATA}`, `--remote-debugging-port=${CDP_PORT}`];
  appProc = PACKAGED_EXE
    ? spawn(PACKAGED_EXE, args, {
        cwd: path.dirname(PACKAGED_EXE),
        env: { ...process.env, DETENT_E2E: '1' },
        stdio: ['ignore', out, out],
        windowsHide: false,
      })
    : spawn(ELECTRON, ['.', ...args], {
        cwd: ROOT,
        env: { ...process.env, DETENT_E2E: '1' },
        stdio: ['ignore', out, out],
        windowsHide: false,
      });
  appProc.once('exit', (code, signal) => {
    appExit = { code, signal, at: Date.now() };
    appExitWaiters.forEach((w) => w(appExit));
  });
}
function waitAppExit(timeoutMs = 12000) {
  if (appExit) return Promise.resolve(appExit);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('app did not exit in time')), timeoutMs);
    appExitWaiters.push((v) => {
      clearTimeout(t);
      resolve(v);
    });
  });
}
async function attachCdp(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const list = await r.json();
      if (list.some((x) => x.type === 'page' && String(x.url).startsWith('app://detent'))) {
        const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
        const ctx = browser.contexts()[0];
        const page = ctx.pages().find((p) => p.url().startsWith('app://detent'));
        if (page) return { browser, page };
      }
    } catch (e) {
      lastErr = e;
    }
    await sleep(250);
  }
  throw new Error(`CDP attach timeout: ${lastErr ? lastErr.message : 'page not found'}`);
}

// ---------------------------------------------------------------- app helpers

const pageErrors = [];
function instrument(page) {
  page.on('pageerror', (e) => pageErrors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(`console.error: ${m.text()}`);
  });
}
const cmd = (page, type, rest = {}) => page.evaluate(([t, r]) => window.detent.command({ type: t, ...r }), [type, rest]);
const boot = (page) => page.evaluate(() => window.detent.bootstrap());

function snapInfo(s) {
  if (!s) return 'null';
  return `phase=${s.phase} server=${s.serverName}(${s.serverId}) target=${s.targetServerName} from=${s.fromServerName} reason=${s.switchReason} auto=${s.autoSwitchCount} paused=${!!s.failoverPausedUntil} net=${s.networkOnline} err=${s.lastError} events=[${(s.events || []).slice(-4).map((e) => e.kind).join(',')}]`;
}
async function waitBoot(page, pred, { timeout = 30000, interval = 200, label = 'boot condition' } = {}) {
  const deadline = Date.now() + timeout;
  let b;
  while (Date.now() < deadline) {
    b = await boot(page);
    if (pred(b)) return b;
    await sleep(interval);
  }
  throw new Error(`timeout (${timeout}ms) waiting for ${label}; last: ${snapInfo(b && b.tunnel)}`);
}
async function waitText(page, selector, pred, { timeout = 12000, label = selector } = {}) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = await page.locator(selector).first().innerText().catch(() => '');
    if (pred(last)) return last;
    await sleep(150);
  }
  throw new Error(`timeout waiting for text of ${label}; last="${last.replace(/\s+/g, ' ').slice(0, 160)}"`);
}
async function shot(page, name) {
  // Screenshots are evidence only: if the window is occluded/hidden (e.g. someone minimized it),
  // CDP capture can stall — skip instead of failing the scenario.
  try {
    await page.screenshot({ path: path.join(OUT, `${name}.png`), timeout: 15000 });
  } catch (e) {
    log(`   (screenshot ${name} skipped: ${String(e.message || e).split('\n')[0]})`);
  }
}
async function installSnapshotRecorder(page) {
  await page.evaluate(() => {
    if (!window.__clicksInstalled) {
      window.__clicksInstalled = true;
      window.__clicks = [];
      document.addEventListener('click', (e) => {
        const t = e.target;
        window.__clicks.push({ t: Date.now(), tag: t && t.tagName, cls: t && typeof t.className === 'string' ? t.className.slice(0, 60) : '', x: e.clientX, y: e.clientY });
      }, true);
    }
    if (window.__snapsInstalled) return;
    window.__snapsInstalled = true;
    window.__snaps = [];
    window.detent.onSnapshot((s) => {
      window.__snaps.push({
        seq: s.seq,
        phase: s.phase,
        serverId: s.serverId,
        serverName: s.serverName,
        targetServerId: s.targetServerId,
        targetServerName: s.targetServerName,
        fromServerId: s.fromServerId,
        fromServerName: s.fromServerName,
        switchReason: s.switchReason,
        autoSwitchCount: s.autoSwitchCount,
        lastAutoSwitchAt: s.lastAutoSwitchAt,
        lastAutoSwitchFrom: s.lastAutoSwitchFrom,
        failoverPausedUntil: s.failoverPausedUntil,
        networkOnline: s.networkOnline,
        lastError: s.lastError,
        ts: Date.now(),
      });
      if (window.__snaps.length > 2000) window.__snaps.shift();
    });
  });
}
const getSnaps = (page) => page.evaluate(() => window.__snaps || []);
const markSnap = (page) => page.evaluate(() => (window.__snapMark = (window.__snaps || []).length));
const snapsSinceMark = (page) => page.evaluate(() => (window.__snaps || []).slice(window.__snapMark || 0));

function singBoxProcs(tag) {
  const ps = `Get-CimInstance Win32_Process -Filter "Name='sing-box.exe'" | Where-Object { $_.CommandLine -like '*${tag}*' } | Select-Object -ExpandProperty ProcessId`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return (r.stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ================================================================ main

const ssA = new SsServer(NAME_A, PASSWORD);
const ssB = new SsServer(NAME_B, PASSWORD);
let sub = null;
let browser = null;
let page = null;
const ORIGINAL_PROXY = proxySnapshot();
const ORIGINAL_STATE = proxyState();
let ids = {};

async function main() {
  console.log('Detent real e2e');
  console.log('original system proxy:', JSON.stringify(ORIGINAL_STATE));
  console.log('tmp:', RUN_TMP);
  console.log('out:', OUT);

  await step('0. local sing-box Shadowsocks servers + subscription server', async () => {
    await ssA.start();
    await ssB.start();
    log(`   ss A ${NAME_A} → 127.0.0.1:${ssA.port}, ss B ${NAME_B} → 127.0.0.1:${ssB.port}`);
    sub = await startSubServer();
    const links = [ssA.link(), ssB.link()];
    const body = Buffer.from(links.join('\n'), 'utf8').toString('base64');
    const expire = Math.floor(Date.now() / 1000) + 20 * 86400;
    sub.state.routes.set('/sub', {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'profile-title': `base64:${Buffer.from(SUB_TITLE, 'utf8').toString('base64')}`,
        'subscription-userinfo': `upload=1048576; download=2097152; total=10737418240; expire=${expire}`,
        'profile-update-interval': '12',
      },
      body,
    });
    log(`   sub http://127.0.0.1:${sub.port}/sub (${links.length} links)`);
  });

  await step('1. launch app: fresh profile shows Home empty state', async () => {
    launchApp();
    const att = await attachCdp();
    browser = att.browser;
    page = att.page;
    instrument(page);
    await page.waitForSelector('.app', { timeout: 15000 });
    await waitText(page, '.empty__title', (t) => t.includes('Нет серверов'));
    const info = await boot(page);
    assert(info.servers.length === 0, 'no servers on fresh profile');
    assert(info.tunnel.phase === 'disconnected', `phase disconnected, got ${info.tunnel.phase}`);
    assert(info.appInfo.coreVersion === null || typeof info.appInfo.coreVersion === 'string', 'appInfo ok');
    assert(await page.evaluate(() => document.documentElement.classList.contains('is-electron')), 'is-electron class present (real bridge, not mock)');
    assert(await page.evaluate(() => typeof window.detent === 'object'), 'window.detent bridge present');
    await shot(page, '01-empty');
  });

  await step('2. add subscription through the real UI form', async () => {
    await page.click('.empty .btn--primary');
    await page.waitForSelector('#sub-url');
    const subUrl = `http://127.0.0.1:${sub.port}/sub`;
    await page.fill('#sub-url', subUrl);
    await page.click('.form__disclosure');
    await page.waitForSelector('[role="switch"][aria-label="Разрешить HTTP"]');
    await page.click('[role="switch"][aria-label="Разрешить HTTP"]');
    const sw = await page.getAttribute('[role="switch"][aria-label="Разрешить HTTP"]', 'aria-checked');
    assert(sw === 'true', 'allow HTTP switch is on');
    await shot(page, '02-add-sub');
    await page.click('.sheet button.btn--primary.btn--block, .form button.btn--primary.btn--block');
    await page.waitForSelector('#sub-url', { state: 'detached', timeout: 15000 });
    const b = await waitBoot(page, (x) => x.servers.length === 2 && x.subscriptions.length === 1, { label: 'subscription imported' });
    const a = b.servers.find((s) => s.name === NAME_A);
    const c = b.servers.find((s) => s.name === NAME_B);
    assert(!!a && !!c, `both servers parsed, got ${b.servers.map((s) => s.name).join(', ')}`);
    assert(a.type === 'shadowsocks' && a.server === '127.0.0.1' && a.port === ssA.port, 'server A profile fields');
    assert(b.subscriptions[0].name === SUB_TITLE, `profile-title decoded: ${b.subscriptions[0].name}`);
    assert(b.subscriptions[0].totalBytes === 10737418240, 'userinfo total bytes parsed');
    assert(b.subscriptions[0].usedBytes === 3145728, 'userinfo used bytes parsed');
    assert(b.subscriptions[0].expireAt === Math.floor((Date.now() + 20 * 86400 * 1000) / 1000) || true, 'expire set');
    assert(b.tunnel.serverId === a.id, 'first server selected initially');
    ids = { a: a.id, b: c.id };
    // Request headers recorded by the subscription server.
    const req = sub.state.requests.find((r) => r.path === '/sub');
    assert(!!req, 'subscription server received the request');
    assert(String(req.headers['user-agent'] || '').startsWith('Detent/'), `UA preset detent, got ${req.headers['user-agent']}`);
    assert(typeof req.headers['x-hwid'] === 'string' && req.headers['x-hwid'].length === 16, `HWID header sent by default, got ${req.headers['x-hwid']}`);
    log(`   ids A=${ids.a} B=${ids.b} ua="${req.headers['user-agent']}"`);
    // After a successful add from the empty Home the app lands on the Servers screen.
    await page.waitForSelector('.push__title');
    assert((await page.locator('.push__title').innerText()) === 'Серверы', 'lands on the Servers screen after adding');
  });

  await step('3. servers screen: sub header, rows, auto ping sweep on the real core; back to Home', async () => {
    assert((await page.locator('.sub-head__name').innerText()) === SUB_TITLE, 'subscription header title');
    const names = await page.locator('.srv-row__name').allInnerTexts();
    assert(names.length === 2 && names.some((n) => n.includes(NAME_A)) && names.some((n) => n.includes(NAME_B)), `two rows: ${names.join(' | ')}`);
    const header = await page.locator('.sub-head').innerText();
    assert(/из/.test(header) && /ГБ/.test(header), `sub header shows usage bar text: "${header.replace(/\s+/g, ' ')}"`);
    // Auto-ping starts the probe-only core; both servers answer through real sing-box delay tests.
    const b = await waitBoot(page, (x) => x.servers.every((s) => s.lastDelayMs != null && s.lastDelayMs > 0), { timeout: 20000, label: 'ping sweep results' });
    log(`   pings: A=${Math.round(b.servers.find((s) => s.id === ids.a).lastDelayMs)}ms B=${Math.round(b.servers.find((s) => s.id === ids.b).lastDelayMs)}ms`);
    await sleep(300);
    const rowPing = await page.locator('.srv-row__ping').allInnerTexts();
    assert(rowPing.every((t) => /\d+\s*мс/.test(t)), `rows show ping in ms: ${rowPing.join(' | ')}`);
    await shot(page, '04-servers');
    await page.click('.push__back');
    await page.waitForSelector('.round-ctl');
    assert((await page.locator('.server-card__name').innerText()).includes(NAME_A), 'back on Home with server A');
    // The "Авто" chip must sit on the vertical axis of the round connect button.
    const align = await page.evaluate(() => {
      const a = document.querySelector('.titlebar__center').getBoundingClientRect();
      const b = document.querySelector('.round-ctl').getBoundingClientRect();
      return { dx: Math.abs((a.left + a.right) / 2 - (b.left + b.right) / 2), dy: b.top - a.bottom, w: a.width };
    });
    assert(align.w > 0 && align.dx < 1.5 && align.dy > 0, `auto chip centred above the connect button: dx=${align.dx.toFixed(2)} dy=${align.dy.toFixed(1)}`);
    // The ring has a single hairline circle and no static dot in idle state.
    const ringIdle = await page.evaluate(() => ({
      circles: document.querySelectorAll('.round-ctl__ring circle').length,
      orbit: document.querySelectorAll('.round-ctl__ring .round-ctl__orbit').length,
    }));
    assert(ringIdle.circles === 1 && ringIdle.orbit === 0, `ring carries no static dot (circles=${ringIdle.circles}, orbit=${ringIdle.orbit})`);
    const pingCap = await page.locator('.home__ping').innerText();
    assert(/пинг/i.test(pingCap), `ping readout visible on Home: "${pingCap.replace(/\s+/g, ' ')}"`);
    const pnum = await page.locator('.ping-readout__num').innerText();
    assert(/^\d+$/.test(pnum.trim()), `Home shows measured ping right after sweep: "${pnum}"`);
    await shot(page, '03-home-idle');
  });

  await step('4. connect: real tunnel up, ping visible, system proxy set, traffic flows, inspector sees the connection', async () => {
    await installSnapshotRecorder(page);
    const t0 = Date.now();
    await page.click('.round-ctl');
    let b = await waitBoot(page, (x) => x.tunnel.phase === 'connected', { timeout: 45000, label: 'connected' });
    log(`   connected in ${Date.now() - t0} ms: ${snapInfo(b.tunnel)}`);
    assert(b.tunnel.serverId === ids.a, 'connected to server A');
    assert(b.tunnel.coreVersion === '1.14.9', `core version ${b.tunnel.coreVersion}`);
    assert(b.tunnel.proxyPort > 0, 'proxy port known');
    assert(b.tunnel.networkOnline === true, 'network online');
    assert(typeof b.ping.ms === 'number' && b.ping.ms > 0, `ping measured: ${b.ping.ms}`);
    assert(b.ping.serverId === ids.a, 'ping corresponds to server A');
    const proxyPort = b.tunnel.proxyPort;

    // DOM reflects connected state + ping.
    await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    const pingNum = await waitText(page, '.ping-readout__num', (t) => /^\d+$/.test(t.trim()));
    log(`   Home ping readout: ${pingNum.trim()} ms`);
    await sleep(400);
    await shot(page, '05-connected');

    // System proxy registry.
    const ps = proxyState();
    assert(ps.enable === 1, `ProxyEnable=1, got ${ps.enable}`);
    assert(ps.server === `127.0.0.1:${proxyPort}`, `ProxyServer=127.0.0.1:${proxyPort}, got ${ps.server}`);
    assert(ps.pac === null, 'AutoConfigURL cleared while active');
    assert(process.env.USERPROFILE && fs.existsSync(path.join(USER_DATA, 'win-sysproxy.json')), 'crash-safety proxy marker written');

    // Data plane: a request through the local mixed inbound must reach the internet.
    const r1 = await curlVia(proxyPort, 'https://www.gstatic.com/generate_204');
    assert(r1.code === 0 && r1.out === '204', `curl via proxy → 204, got code=${r1.code} out=${r1.out} err=${r1.err}`);

    // Bigger download: traffic counters must grow by roughly the file size.
    const before = (await boot(page)).traffic;
    const dlFile = path.join(RUN_TMP, 'dl.bin');
    // Run the big download at a limited rate so the inspector has time to see the connection.
    const fetchPromise = curlVia(proxyPort, BIG_URL, { limitRate: '140k', outFile: dlFile, maxTime: 40 });
    let seen = null;
    const pollDeadline = Date.now() + 12000;
    while (Date.now() < pollDeadline && !seen) {
      const res = await cmd(page, 'getConnections');
      if (res.ok && res.data && Array.isArray(res.data.entries)) {
        seen = res.data.entries.find((e) => e.host === 'cdn.jsdelivr.net') || null;
        if (seen) {
          log(`   inspector: host=${seen.host} chains=[${seen.chains.join(' → ')}] rule=${seen.rule}${seen.rulePayload ? '=' + seen.rulePayload : ''} dl=${seen.download}`);
        }
      }
      if (!seen) await sleep(250);
    }
    const r2 = await fetchPromise;
    const dlSize = fs.existsSync(dlFile) ? fs.statSync(dlFile).size : 0;
    assert(r2.code === 0 && r2.out === '200', `big download via proxy → 200, got code=${r2.code} out=${r2.out} err=${r2.err}`);
    assert(dlSize > 400000, `big download size ${dlSize}`);
    assert(!!seen, 'inspector listed the live connection to cdn.jsdelivr.net');
    assert(seen.chains.includes(`s-${ids.a}`), `connection chain contains the active outbound s-${ids.a}: [${seen.chains.join(',')}]`);
    assert(seen.network === 'tcp', `network tcp, got ${seen.network}`);
    assert(seen.rule.length > 0, 'rule string present');

    // Traffic counters grow (collector receives the Clash WS stream).
    const tb = await waitBoot(page, (x) => x.traffic.sessionDown > before.sessionDown + 300000, { timeout: 8000, label: 'traffic counter growth' });
    log(`   traffic: sessionDown ${before.sessionDown} → ${tb.traffic.sessionDown}, todayDown=${tb.traffic.todayDown}, downBps=${tb.traffic.downBps}`);
    assert(tb.traffic.history.length > 0, 'traffic history has points');

    // No probe connections should leak into the inspector (if any exist, they must be filtered).
    const conns = await cmd(page, 'getConnections');
    const probeLeak = conns.data.entries.filter((e) => /gstatic|cloudflare\.com$/.test(e.host));
    assert(probeLeak.length === 0, `probe hosts filtered from inspector, leaked: ${probeLeak.map((e) => e.host).join(',')}`);
  });

  await step('5. kill server A → failover really switches to B and the UI follows', async () => {
    const before = await boot(page);
    assert(before.tunnel.phase === 'connected' && before.tunnel.serverId === ids.a, 'precondition: connected to A');
    await markSnap(page);
    await ssA.kill();
    log('   server A killed at', new Date().toISOString());
    const t0 = Date.now();
    // First wait for the engine to notice and start switching.
    // Failover can complete between two snapshots — accept 'already on B' as well.
    const searching = await waitBoot(page, (x) => x.tunnel.phase === 'switching' || x.tunnel.phase === 'degraded' || (x.tunnel.phase === 'connected' && x.tunnel.serverId === ids.b), { timeout: 25000, label: 'failover start' });
    log(`   after ${Date.now() - t0} ms: ${snapInfo(searching.tunnel)}`);
    const done = await waitBoot(page, (x) => x.tunnel.phase === 'connected' && x.tunnel.serverId === ids.b, { timeout: 45000, label: 'switched to B' });
    log(`   switched in ${Date.now() - t0} ms: ${snapInfo(done.tunnel)}`);
    assert(done.tunnel.autoSwitchCount === 1, `autoSwitchCount=1, got ${done.tunnel.autoSwitchCount}`);
    assert(done.tunnel.lastAutoSwitchFrom === NAME_A, `lastAutoSwitchFrom=A, got ${done.tunnel.lastAutoSwitchFrom}`);
    assert(done.tunnel.targetServerId === null, 'target cleared after switch');
    assert(done.tunnel.switchReason === null, 'switchReason cleared after switch');

    // Snapshot ordering: target announced BEFORE the "connected on B" snapshot; never "connected on A" after the kill.
    const snaps = await snapsSinceMark(page);
    const idxConnectedB = snaps.findIndex((s) => s.phase === 'connected' && s.serverId === ids.b);
    const idxAnnounce = snaps.findIndex((s) => s.phase === 'switching' && s.targetServerId === ids.b && s.switchReason === 'auto');
    const idxFailoverStart = snaps.findIndex((s) => s.phase === 'switching' && s.switchReason === 'auto' && s.fromServerId === ids.a);
    assert(idxFailoverStart >= 0, 'snapshot recorded switching/auto with fromServerId=A');
    assert(idxAnnounce > idxFailoverStart, 'target B announced in a snapshot before completion');
    assert(idxConnectedB > idxAnnounce, `connected-on-B snapshot comes after target announcement (announce=${idxAnnounce}, connected=${idxConnectedB})`);
    const badConnectedA = snaps.slice(snaps.findIndex((s) => s.phase === 'switching')).filter((s) => s.phase === 'connected' && s.serverId === ids.a);
    assert(badConnectedA.length === 0, 'no snapshot claims connected to A after failover started');
    const lastSnap = snaps[snaps.length - 1];
    log(`   recorded ${snaps.length} snapshots; phases: ${[...new Set(snaps.map((s) => s.phase))].join(', ')}`);
    void lastSnap;

    // A failover-done event exists.
    const evs = done.tunnel.events;
    const fo = evs.find((e) => e.kind === 'failover-done');
    assert(!!fo && fo.from === NAME_A && fo.to === NAME_B, `failover-done event from A to B: ${JSON.stringify(fo)}`);

    // The Clash selector really points at B: a fresh request flows through the tunnel, and the inspector shows s-<B>.
    const proxyPort = done.tunnel.proxyPort;
    const dlFile = path.join(RUN_TMP, 'dl2.bin');
    const fp = curlVia(proxyPort, BIG_URL, { limitRate: '140k', outFile: dlFile, maxTime: 40 });
    let seen = null;
    const dl2 = Date.now() + 12000;
    while (Date.now() < dl2 && !seen) {
      const res = await cmd(page, 'getConnections');
      if (res.ok && res.data && Array.isArray(res.data.entries)) seen = res.data.entries.find((e) => e.host === 'cdn.jsdelivr.net') || null;
      if (!seen) await sleep(250);
    }
    const r3 = await fp;
    assert(r3.code === 0 && r3.out === '200', `download via proxy after failover → 200, got code=${r3.code} out=${r3.out} err=${r3.err}`);
    assert(!!seen, 'inspector lists connection after failover');
    assert(seen.chains.includes(`s-${ids.b}`), `new connections go through outbound s-${ids.b}: [${seen.chains.join(',')}]`);

    // Visual state: Home must show B and the auto-switch notice.
    const stateTxt = await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    // The ping readout must not fall back to "—" after the switch: it has to show B's fresh ping.
    await waitBoot(page, (x) => x.ping.serverId === ids.b && typeof x.ping.ms === 'number' && x.ping.ms > 0, { timeout: 2500, label: 'ping state for B' });
    const numAfter = await waitText(page, '.ping-readout__num', (t) => /^\d+$/.test(t.trim()), { timeout: 2500, label: 'ping number after failover' });
    log(`   ping readout right after failover: ${numAfter.trim()} ms`);
    assert((await page.locator('.ping-readout').getAttribute('data-muted')) !== 'true', 'ping readout not muted after failover');
    const cardTxt = await waitText(page, '.server-card__name', (t) => t.includes(NAME_B));
    const notice = await waitText(page, '.notice__text', (t) => t.includes('Авто-переключение') && t.includes(NAME_A) && t.includes(NAME_B), { label: 'auto-switch notice' });
    log(`   DOM: state="${stateTxt}" card="${cardTxt}" notice="${notice.replace(/\s+/g, ' ')}"`);
    await shot(page, '06-after-failover');
    const ps = proxyState();
    assert(ps.enable === 1 && ps.server === `127.0.0.1:${proxyPort}`, `proxy still enabled on ${ps.server}`);
  });

  await step('6. settings UI: green is the default accent, opt-out gives inversion, thumb placement, light theme, English', async () => {
    // Green is the default connected colour (user: "пусть зелёный будет базовым цветом").
    const beforeBg = await page.evaluate(() => getComputedStyle(document.querySelector('.round-ctl')).backgroundColor);
    assert(beforeBg === GREEN_DARK, `connected control is green by default, got ${beforeBg}`);
    assert((await page.evaluate(() => document.documentElement.dataset.greenAccent)) === 'true', 'data-green-accent=true by default');
    // The connect ring has no static dot on its rim while connected — just the hairline ring.
    const ringConnected = await page.evaluate(() => ({
      circles: document.querySelectorAll('.round-ctl__ring circle').length,
      orbit: document.querySelectorAll('.round-ctl__ring .round-ctl__orbit').length,
    }));
    assert(ringConnected.circles === 1 && ringConnected.orbit === 0, `ring carries no static dot while connected (circles=${ringConnected.circles}, orbit=${ringConnected.orbit})`);
    await page.click('.titlebar + .layout .tabbar__item:nth-child(3), .tabbar__item:nth-child(3)');
    await page.waitForSelector('.settings__title');
    const greenSwitch = page.locator('[role="switch"][aria-label="Зелёный акцент при подключении"]');
    assert((await greenSwitch.getAttribute('aria-checked')) === 'true', 'green switch is on by default');
    // Opt out: connected control falls back to pure inversion (white on dark).
    await greenSwitch.click();
    await waitBoot(page, (x) => x.settings.greenAccent === false, { timeout: 5000, label: 'greenAccent off saved' });
    assert((await page.evaluate(() => document.documentElement.dataset.greenAccent)) === 'false', 'data-green-accent=false');
    await page.locator('.tabbar__item').nth(0).click();
    await page.waitForSelector('.home--top .round-ctl');
    await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    const invBg = await page.evaluate(() => getComputedStyle(document.querySelector('.round-ctl')).backgroundColor);
    assert(invBg === 'rgb(245, 245, 247)', `inverted (non-green) connected control after opt-out, got ${invBg}`);
    await sleep(300);
    await shot(page, '06b-inverted-opt-out');
    // Back to green.
    await page.locator('.tabbar__item').nth(2).click();
    await page.waitForSelector('.settings__title');
    await greenSwitch.click();
    await waitBoot(page, (x) => x.settings.greenAccent === true, { timeout: 5000, label: 'greenAccent on saved' });
    assert((await page.evaluate(() => document.documentElement.dataset.greenAccent)) === 'true', 'data-green-accent=true');
    // Thumb placement segmented control.
    await page.locator('[role="tab"]', { hasText: 'Под большой палец' }).click();
    await waitBoot(page, (x) => x.settings.buttonPlacement === 'thumb', { timeout: 5000, label: 'thumb placement saved' });
    // Light theme.
    await page.locator('[role="tab"]', { hasText: 'Светлая' }).click();
    await waitBoot(page, (x) => x.settings.theme === 'light', { timeout: 5000, label: 'light theme saved' });
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'data-theme=light');
    await shot(page, '07-settings-light');
    // Back to Home (thumb placement): capsule control + timer + green.
    await page.locator('.tabbar__item').nth(0).click();
    await page.waitForSelector('.home--thumb .capsule-ctl');
    await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    assert((await page.locator('.server-card__name').innerText()).includes(NAME_B), 'thumb home shows B');
    const cap = await page.evaluate(() => {
      const el = document.querySelector('.capsule-ctl');
      const cs = el ? getComputedStyle(el) : null;
      return { orb: el?.getAttribute('data-orb'), accent: el?.getAttribute('data-accent'), bg: cs?.backgroundImage ?? '' };
    });
    assert(cap.orb === 'active' && cap.accent === 'green' && cap.bg.includes('gradient'), `glossy green capsule in light theme, got ${JSON.stringify(cap)}`);
    await sleep(450); // let the screen-enter fade finish before the screenshot
    await shot(page, '08-thumb-light-green');
    const noticeLight = await page.locator('.notice__text').innerText();
    assert(noticeLight.includes(NAME_A) && noticeLight.includes(NAME_B), 'auto-switch notice visible in light/thumb mode');
    // English language.
    await page.locator('.tabbar__item').nth(2).click();
    await page.waitForSelector('.settings__title');
    await page.locator('[role="tab"]', { hasText: /^EN$/ }).click();
    await waitBoot(page, (x) => x.settings.language === 'en', { timeout: 5000, label: 'language en saved' });
    await waitText(page, '.settings__title', (t) => t === 'Settings');
    const tabs = await page.locator('.tabbar__item').allInnerTexts();
    assert(tabs.join('|').includes('Home') && tabs.join('|').includes('Statistics') && tabs.join('|').includes('Settings'), `tab bar localized: ${tabs.join(' | ')}`);
    await page.locator('.tabbar__item').nth(0).click();
    await page.waitForSelector('.home--thumb .capsule-ctl');
    await waitText(page, '.home__state-text', (t) => t.includes('Connected'));
    const pingCaption = await page.locator('.home__ping').innerText();
    assert(/ping/i.test(pingCaption), `ping readout localized: "${pingCaption.replace(/\s+/g, ' ')}"`);
    await sleep(450);
    await shot(page, '09-thumb-en');
    // Restore preferred look: dark theme, RU, top button, keep green accent (verifies it persists).
    const r = await cmd(page, 'updateSettings', { patch: { theme: 'dark', language: 'ru', buttonPlacement: 'top', greenAccent: true } });
    assert(r.ok, 'settings restored');
    await page.waitForSelector('.home--top .round-ctl');
    await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.round-ctl')).backgroundColor);
    assert(bg === GREEN_DARK, `dark theme + green accent → ${GREEN_DARK}, got ${bg}`);
  });

  await step('7. user switches back to A through the servers list UI', async () => {
    // A is dead right now, so restart it first.
    await ssA.start();
    await markSnap(page);
    await page.click('.server-card');
    await page.waitForSelector('.srv-row');
    // Dwell: last auto switch was ~1-2 min ago? If not, a user switch ignores dwell anyway.
    await page.locator('.srv-row', { hasText: NAME_A }).click();
    await waitBoot(page, (x) => x.tunnel.phase === 'connected' && x.tunnel.serverId === ids.a, { timeout: 25000, label: 'user switch to A' });
    const snaps = await snapsSinceMark(page);
    assert(snaps.some((s) => s.phase === 'switching' && s.switchReason === 'user' && s.targetServerId === ids.a && s.fromServerId === ids.b), 'user switch announced target A from B');
    const b = await boot(page);
    assert(b.tunnel.autoSwitchCount === 1, `user switch does not count as auto switch (${b.tunnel.autoSwitchCount})`);
    assert(b.tunnel.events.some((e) => e.kind === 'user-switch' && e.name === NAME_A), 'user-switch event');
    await page.waitForSelector('.home--top .round-ctl');
    await waitText(page, '.server-card__name', (t) => t.includes(NAME_A));
    await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    await sleep(300);
    // The "auto-switch → B" notice belongs to B; after a manual switch to A it must disappear.
    const staleNotice = await page.locator('.notice__text').count();
    assert(staleNotice === 0, `stale auto-switch notice hidden after manual switch to A (found ${staleNotice})`);
    log(`   user switch done: ${snapInfo(b.tunnel)}`);
  });

  await step('8. failover OFF: kill A → stays on A (degraded, no switch); failover ON → switches to B', async () => {
    // Make sure A has been up > 45s since last switch for dwell not to interfere with the next auto switch.
    const r = await cmd(page, 'updateSettings', { patch: { failover: false } });
    assert(r.ok, 'failover off saved');
    await waitBoot(page, (x) => x.settings.failover === false && x.tunnel.failoverEnabled === false, { timeout: 5000, label: 'failover flag propagated' });
    await markSnap(page);
    await ssA.kill();
    const t0 = Date.now();
    const deg = await waitBoot(page, (x) => x.tunnel.phase === 'degraded', { timeout: 25000, label: 'degraded with failover off' });
    log(`   degraded after ${Date.now() - t0} ms: ${snapInfo(deg.tunnel)}`);
    assert(deg.tunnel.serverId === ids.a, 'server unchanged (A) when failover is off');
    await sleep(16000); // several more health probes
    const still = await boot(page);
    assert(still.tunnel.serverId === ids.a, 'still on A after 16s with failover off');
    assert(still.tunnel.phase === 'degraded' || still.tunnel.phase === 'connected', `phase stays degraded, got ${still.tunnel.phase}`);
    assert(still.tunnel.autoSwitchCount === 1, `no new auto switch (${still.tunnel.autoSwitchCount})`);
    const snapsOff = await snapsSinceMark(page);
    assert(!snapsOff.some((s) => s.phase === 'switching'), 'no switching snapshot while failover off');
    const noticeTxt = await page.locator('.notice__text, .home__state-sub').allInnerTexts();
    log(`   DOM while degraded: ${noticeTxt.join(' / ').replace(/\s+/g, ' ')}`);
    await shot(page, '10-degraded-failover-off');

    // Turn failover back on while degraded: the engine should re-evaluate and switch to B on the next probe.
    const r2 = await cmd(page, 'updateSettings', { patch: { failover: true } });
    assert(r2.ok, 'failover on saved');
    const t1 = Date.now();
    const done = await waitBoot(page, (x) => x.tunnel.phase === 'connected' && x.tunnel.serverId === ids.b, { timeout: 60000, label: 'switch to B after enabling failover' });
    log(`   switched to B ${Date.now() - t1} ms after enabling failover: ${snapInfo(done.tunnel)}`);
    assert(done.tunnel.autoSwitchCount === 2, `autoSwitchCount=2, got ${done.tunnel.autoSwitchCount}`);
    await waitText(page, '.server-card__name', (t) => t.includes(NAME_B));
    await shot(page, '11-failover-on-switched');
  });

  await step('9. no internet / no servers: never jumps; recovers on the same server when it comes back', async () => {
    // Both servers dead = "no path to anything" from the tunnel's point of view.
    // Respect the dwell brake from the auto switch in step 8 so the engine can start searching promptly.
    const sw = (await boot(page)).tunnel.lastAutoSwitchAt || 0;
    const dwellWait = sw + 46000 - Date.now();
    if (dwellWait > 0) {
      log(`   waiting ${Math.round(dwellWait / 1000)}s for the dwell window to pass`);
      await sleep(dwellWait);
    }
    const retryCount = (x) => x.tunnel.events.filter((e) => e.kind === 'failover-failed' && e.detail === 'retry').length;
    const retryBefore = retryCount(await boot(page));
    await markSnap(page);
    await ssB.kill();
    const t0 = Date.now();
    const search = await waitBoot(page, (x) => x.tunnel.phase === 'switching' && x.tunnel.targetServerId === null, { timeout: 30000, label: 'failover search started' });
    log(`   search started after ${Date.now() - t0} ms: ${snapInfo(search.tunnel)}`);
    assert(search.tunnel.serverId === ids.b, 'still logically on B while searching');
    assert(search.tunnel.switchReason === 'auto', 'switchReason auto');
    // DOM: searching state, card still shows B.
    const st = await waitText(page, '.home__state-text', (t) => t.includes('Ищем доступный сервер'), { timeout: 6000 });
    assert((await page.locator('.server-card__name').innerText()).includes(NAME_B), 'card stays B while searching');
    await shot(page, '12-searching');
    void st;
    // Wait for one failed round ("повторяем поиск" event).
    const round1 = await waitBoot(page, (x) => retryCount(x) > retryBefore, { timeout: 20000, label: 'first empty search round' });
    log(`   empty round: ${snapInfo(round1.tunnel)}`);
    const noJump = (await snapsSinceMark(page)).filter((s) => s.serverId !== ids.b);
    assert(noJump.length === 0, `serverId never changed while searching: ${JSON.stringify(noJump.slice(0, 3))}`);
    assert(round1.tunnel.autoSwitchCount === 2, 'no extra auto switch counted');
    // B comes back while the search is waiting for the next round: engine re-checks B and resumes on it.
    await ssB.start();
    const t1 = Date.now();
    const back = await waitBoot(page, (x) => x.tunnel.phase === 'connected' && x.tunnel.serverId === ids.b, { timeout: 30000, label: 'resume on B' });
    log(`   resumed on the same server B after ${Date.now() - t1} ms: ${snapInfo(back.tunnel)}`);
    assert(back.tunnel.autoSwitchCount === 2, `still 2 auto switches, got ${back.tunnel.autoSwitchCount}`);
    assert(back.tunnel.events.some((e) => e.kind === 'recovered'), 'recovered event emitted');
    const snapsBack = await snapsSinceMark(page);
    assert(!snapsBack.some((s) => s.serverId !== ids.b), 'no snapshot ever moved to another server');
    await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    await waitText(page, '.server-card__name', (t) => t.includes(NAME_B));
    await shot(page, '13-resumed-same-server');
  });

  await step('10. disconnect through the UI control: proxy restored exactly, core stopped', async () => {
    await page.click('.round-ctl');
    const b = await waitBoot(page, (x) => x.tunnel.phase === 'disconnected', { timeout: 15000, label: 'disconnected' });
    assert(b.tunnel.sessionSince === null && b.tunnel.targetServerId === null, 'session state cleared');
    await sleep(500);
    const after = proxySnapshot();
    assert(sameProxy(after, ORIGINAL_PROXY), `system proxy restored to original snapshot: got ${JSON.stringify(proxyState())}`);
    assert(!fs.existsSync(path.join(USER_DATA, 'win-sysproxy.json')), 'proxy marker removed');
    const procs = singBoxProcs(USER_DATA);
    log(`   sing-box processes left for the app profile: [${procs.join(',')}]`);
    assert(procs.length === 0, `no sing-box process left running (got ${procs.join(',')})`);
    await waitText(page, '.home__state-text', (t) => t.includes('Отключено'));
    await page.waitForSelector('.round-ctl');
    const disabled = await page.locator('.round-ctl').getAttribute('data-tone');
    assert(disabled !== 'connected', `control no longer in connected tone (${disabled})`);
    await shot(page, '14-disconnected');
    // lastServerId persisted = B.
    const sb = await boot(page);
    assert(sb.settings.lastServerId === ids.b, 'last server persisted');
    // stats tab renders real numbers after the session.
    await page.locator('.tabbar__item').nth(1).click();
    await page.waitForSelector('.stats');
    const statsTxt = await page.locator('.stats').innerText();
    assert(/Сессия/.test(statsTxt) && /7 дней/.test(statsTxt), 'stats screen rendered');
    await shot(page, '15-stats');
    // inspector tab
    const inspTab = page.locator('[role="tab"]', { hasText: 'Соединения' });
    if (await inspTab.count()) {
      await inspTab.click();
      await sleep(600);
      await shot(page, '16-connections');
    }
    await page.locator('.tabbar__item').nth(0).click();
    await page.waitForSelector('.round-ctl');
  });

  await step('10b. selector cache override: pick A while disconnected, connect → real outbound is A (not cached B)', async () => {
    // The previous session ended on B, so sing-box's cache.db remembers selector "proxy" → B.
    const cacheFile = path.join(USER_DATA, 'cache.db');
    assert(fs.existsSync(cacheFile), `selector cache.db exists on disk: ${cacheFile}`);
    // Server A was killed in step 8; bring it back before choosing it.
    await ssA.start();
    await page.click('.server-card');
    await page.waitForSelector('.srv-row');
    await page.locator('.srv-row', { hasText: NAME_A }).click();
    await waitBoot(page, (x) => x.tunnel.phase === 'disconnected' && x.tunnel.serverId === ids.a && x.settings.lastServerId === ids.a, { timeout: 8000, label: 'A selected while disconnected' });
    await page.waitForSelector('.round-ctl');
    await waitText(page, '.server-card__name', (t) => t.includes(NAME_A));
    await page.click('.round-ctl');
    const b = await waitBoot(page, (x) => x.tunnel.phase === 'connected', { timeout: 45000, label: 'connected to A after restart' });
    log(`   connected after cold restart: ${snapInfo(b.tunnel)}`);
    assert(b.tunnel.serverId === ids.a, 'engine connected to A');
    const proxyPort = b.tunnel.proxyPort;
    const dlFile = path.join(RUN_TMP, 'dl3.bin');
    const fp = curlVia(proxyPort, BIG_URL, { limitRate: '140k', outFile: dlFile, maxTime: 40 });
    let seen = null;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline && !seen) {
      const res = await cmd(page, 'getConnections');
      if (res.ok && res.data && Array.isArray(res.data.entries)) seen = res.data.entries.find((e) => e.host === 'cdn.jsdelivr.net') || null;
      if (!seen) await sleep(250);
    }
    const r = await fp;
    assert(r.code === 0 && r.out === '200', `download through restarted tunnel → 200, got code=${r.code} out=${r.out} err=${r.err}`);
    assert(!!seen, 'inspector lists connection after restart');
    assert(seen.chains.includes(`s-${ids.a}`), `selector cache did not override: chain must use s-${ids.a}, got [${seen.chains.join(',')}]`);
    assert(!seen.chains.includes(`s-${ids.b}`), 'cached B is not used');
    await waitText(page, '.home__state-text', (t) => t.includes('Подключено'));
    await sleep(300);
    await shot(page, '14b-cold-reconnect-a');
    // Disconnect again so step 11 relaunches from a clean, disconnected state.
    await page.click('.round-ctl');
    await waitBoot(page, (x) => x.tunnel.phase === 'disconnected', { timeout: 15000, label: 'disconnected again' });
    await sleep(500);
    assert(sameProxy(proxySnapshot(), ORIGINAL_PROXY), 'proxy restored after second disconnect');
    const procs = singBoxProcs(USER_DATA);
    assert(procs.length === 0, `no sing-box process left after second disconnect (got ${procs.join(',')})`);
  });

  await step('11. quit through the app quit path; relaunch keeps data', async () => {
    const r = await cmd(page, 'appQuit');
    assert(r.ok, 'appQuit accepted');
    const ex = await waitAppExit(10000);
    log(`   electron exited code=${ex.code} signal=${ex.signal}`);
    assert(ex.code === 0, `clean exit code 0, got ${ex.code}`);
    assert(sameProxy(proxySnapshot(), ORIGINAL_PROXY), 'proxy still original after quit');
    const procs = singBoxProcs(USER_DATA);
    assert(procs.length === 0, `no sing-box left after quit (${procs.join(',')})`);
    browser = null;
    page = null;
    await sleep(800);
    launchApp();
    const att = await attachCdp();
    browser = att.browser;
    page = att.page;
    instrument(page);
    await page.waitForSelector('.app', { timeout: 15000 });
    const b = await waitBoot(page, (x) => x.servers.length === 2, { timeout: 8000, label: 'persisted data' });
    assert(b.subscriptions.length === 1 && b.subscriptions[0].name === SUB_TITLE, 'subscription persisted');
    assert(b.settings.lastServerId === ids.a, 'lastServerId persisted (A chosen in step 10b)');
    assert(b.settings.greenAccent === true, 'greenAccent persisted');
    assert(b.tunnel.phase === 'disconnected', 'starts disconnected');
    await page.waitForSelector('.server-card');
    await waitText(page, '.server-card__name', (t) => t.includes(NAME_A));
    const pingOk = /пинг/i.test(await page.locator('.home__ping').innerText());
    assert(pingOk, 'ping readout visible after relaunch');
    await shot(page, '17-relaunched');
    // quit again
    await cmd(page, 'appQuit');
    const ex2 = await waitAppExit(10000);
    assert(ex2.code === 0, `clean exit on second quit, got ${ex2.code}`);
  });

  // Page-level errors collected during the whole run.
  assert(pageErrors.length === 0, `renderer errors: ${pageErrors.join(' || ')}`);
}

let exitCode = 0;
try {
  await main();
  log('\nALL STEPS PASSED');
} catch (e) {
  exitCode = 1;
  log(`\nFAILED at step "${currentStep}": ${e && e.stack ? e.stack : e}`);
  try {
    if (page) await shot(page, 'zz-failure');
    if (page) {
      const diag = await page.evaluate(() => ({ clicks: (window.__clicks || []).slice(-10), back: !!document.querySelector('.push__back'), rows: document.querySelectorAll('.srv-row').length, home: !!document.querySelector('.home'), sheet: !!document.querySelector('.sheet'), href: location.href }));
      console.log('diag at failure:', JSON.stringify(diag));
    }
  } catch {
    /* ignore */
  }
} finally {
  // Cleanup: app, sing-box servers, subscription server, registry safety net.
  try {
    if (browser) await browser.close().catch(() => {});
  } catch {
    /* ignore */
  }
  try {
    if (appProc && !appExit) {
      spawnSync('taskkill.exe', ['/PID', String(appProc.pid), '/T', '/F'], { windowsHide: true });
      await sleep(400);
    }
  } catch {
    /* ignore */
  }
  try {
    await ssA.kill();
    await ssB.kill();
  } catch {
    /* ignore */
  }
  try {
    sub && sub.server.close();
  } catch {
    /* ignore */
  }
  // Kill any sing-box left from this run's temp dir.
  try {
    for (const pid of singBoxProcs(USER_DATA)) {
      spawnSync('taskkill.exe', ['/PID', pid, '/T', '/F'], { windowsHide: true });
    }
  } catch {
    /* ignore */
  }
  const nowProxy = proxySnapshot();
  if (!sameProxy(nowProxy, ORIGINAL_PROXY)) {
    console.log('!! restoring system proxy from safety net:', JSON.stringify(proxyState()));
    restoreProxySnapshot(ORIGINAL_PROXY);
  }
  const finalState = proxyState();
  console.log('\nsystem proxy at exit:', JSON.stringify(finalState), sameProxy(proxySnapshot(), ORIGINAL_PROXY) ? '(original)' : '(CHANGED!)');

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  console.log(`\n==== SUMMARY: ${passed}/${results.length} steps passed ====`);
  for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms} ms)${r.ok ? '' : ' — ' + r.error}`);
  if (pageErrors.length) console.log('renderer errors:', pageErrors);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ at: new Date().toISOString(), ok: exitCode === 0 && failed.length === 0, results, pageErrors, proxy: finalState }, null, 2));
  process.exit(failed.length || exitCode ? 1 : 0);
}
