#!/usr/bin/env node
// Runs inside a macOS Sequoia GitHub Actions runner: serves a local test subscription, launches the
// packaged Dizo.app through Playwright's Electron driver and exercises the real subscription fetch
// path plus every network stack from its main process.
// Usage: node scripts/macos-net-diag.mjs /Volumes/Dizo/Dizo.app
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const appPath = process.argv[2];
if (!appPath) {
  console.error('usage: node scripts/macos-net-diag.mjs /path/to/Dizo.app');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = fs.readFileSync(path.join(root, 'tests/fixtures/subscription-test.txt'), 'utf8');

const fixtureGzip = zlib.gzipSync(Buffer.from(fixture, 'utf8'));
// Raw UTF-8 bytes in a header value, as some Russian panels send for profile-title.
const cyrillicHeader = Buffer.from('Привет', 'utf8').toString('latin1');
const server = http.createServer((req, res) => {
  if (req.url === '/sub') {
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'subscription-userinfo': 'upload=100; download=200; total=1000; expire=1900000000',
    });
    res.end(fixture);
    return;
  }
  if (req.url === '/gzip') {
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-encoding': 'gzip',
      'profile-title': cyrillicHeader,
      'subscription-userinfo': 'upload=100; download=200; total=1000; expire=1900000000',
    });
    res.end(fixtureGzip);
    return;
  }
  if (req.url === '/redir') {
    res.writeHead(302, { location: '/sub' });
    res.end();
    return;
  }
  if (req.url === '/redir-gzip') {
    res.writeHead(301, { location: '/gzip' });
    res.end();
    return;
  }
  res.writeHead(404);
  res.end('nope');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const localBase = `http://127.0.0.1:${port}`;

const executablePath = `${appPath}/Contents/MacOS/Dizo`;
const app = await electron.launch({
  executablePath,
  args: [],
  env: { ...process.env, DIZO_DIAG: '1' },
  timeout: 60_000,
});
const mainStdout = [];
const mainStderr = [];
app.process().stdout?.on('data', (d) => mainStdout.push(String(d)));
app.process().stderr?.on('data', (d) => mainStderr.push(String(d)));

const result = await app.evaluate(async ({ app, net }, localBase) => {
  const os = process.getBuiltinModule('node:os');
  const cp = process.getBuiltinModule('node:child_process');
  const https = process.getBuiltinModule('node:https');
  const out = {
    app: { name: app.getName(), version: app.getVersion(), isPackaged: app.isPackaged },
    versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome },
    runtime: { platform: process.platform, arch: process.arch, osRelease: os.release(), osType: os.type() },
    probes: {},
  };
  const describe = (e) => {
    const parts = [];
    let cur = e;
    for (let i = 0; cur && i < 5; i++) {
      if (cur instanceof Error) {
        const c = cur;
        if (c.message) parts.push(c.message);
        if (typeof c.code === 'string' && c.code && !parts.includes(c.code)) parts.push(c.code);
        cur = c.cause;
      } else {
        parts.push(String(cur));
        break;
      }
    }
    return parts.join(': ') || String(e);
  };
  const urls = [
    'https://example.com/',
    'https://api.github.com/repos/doctorBax/dizo/releases/latest',
    'https://govpn.su/',
    `${localBase}/sub`,
  ];
  for (const url of urls) {
    const row = {};
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'manual' });
      row.nodeFetch = `${r.status} ${r.headers.get('content-type') ?? ''}`;
      try {
        await r.body?.cancel();
      } catch {
        /* ignore */
      }
    } catch (e) {
      row.nodeFetch = 'ERR ' + describe(e);
    }
    try {
      const r = await net.fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'manual' });
      row.netFetch = `${r.status} ${r.headers.get('content-type') ?? ''}`;
      try {
        await r.body?.cancel();
      } catch {
        /* ignore */
      }
    } catch (e) {
      row.netFetch = 'ERR ' + describe(e);
    }
    if (!url.startsWith(localBase)) {
      try {
        const r = await new Promise((resolve, reject) => {
          const req = https.get(url, { timeout: 15_000, headers: { 'User-Agent': 'Dizo-Diag' } }, (res) => {
            res.resume();
            resolve(`${res.statusCode} ${res.headers['content-type'] ?? ''}`);
          });
          req.on('timeout', () => req.destroy(new Error('timeout')));
          req.on('error', reject);
        });
        row.httpsGet = r;
      } catch (e) {
        row.httpsGet = 'ERR ' + describe(e);
      }
    }
    try {
      const lines = [
        `url = "${url.replace(/"/g, '\\"')}"`,
        'silent',
        'show-error',
        'dump-header = "-"',
        'connect-timeout = 15',
        'max-time = 20',
      ];
      const r = cp.spawnSync('/usr/bin/curl', ['-K', '-'], { input: lines.join('\n') + '\n', encoding: 'utf8', timeout: 25_000 });
      const first = (r.stdout || '').split(/\r?\n/).find((l) => /^HTTP\//i.test(l)) ?? '';
      row.curl = r.status === 0 ? first : `ERR exit ${r.status}: ${(r.stderr || '').trim()}`;
    } catch (e) {
      row.curl = 'ERR ' + describe(e);
    }
    out.probes[url] = row;
  }
  // Manual redirect behaviour per stack.
  for (const [name, fn] of [
    ['nodeFetch', (u, i) => fetch(u, i)],
    ['netFetch', (u, i) => net.fetch(u, i)],
  ]) {
    try {
      const r = await fn(`${localBase}/redir`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      out[`redirect_${name}`] = `${r.status} location=${r.headers.get('location')}`;
      try {
        await r.body?.cancel();
      } catch {
        /* ignore */
      }
    } catch (e) {
      out[`redirect_${name}`] = 'ERR ' + describe(e);
    }
  }
  // System proxy / DNS sanity (read-only).
  try {
    out.proxy = cp.spawnSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 5000 }).stdout?.trim();
  } catch (e) {
    out.proxy = 'ERR ' + describe(e);
  }
  try {
    out.dns = cp.spawnSync('/usr/bin/dscacheutil', ['-q', 'host', '-a', 'name', 'api.github.com'], { encoding: 'utf8', timeout: 5000 }).stdout?.slice(0, 600);
  } catch (e) {
    out.dns = 'ERR ' + describe(e);
  }
  return out;
}, localBase);

const page = await app.firstWindow({ timeout: 30_000 });
await page.waitForLoadState('domcontentloaded');

// Real UI flow: write a link to the macOS pasteboard, open "Add server", press the Paste button,
// enable Allow HTTP, submit, and confirm the subscription was actually fetched and stored.
const uiFlow = {};
try {
  const clipText = `${localBase}/sub`;
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipText);
  await page.waitForTimeout(300);
  const addBtn = page.locator('button').filter({ hasText: /Add server|Добавить сервер/i }).first();
  await addBtn.click({ timeout: 15_000 });
  await page.waitForSelector('#sub-url', { timeout: 10_000 });
  const urlBox = page.locator('#sub-url').locator('xpath=ancestor::div[contains(@class,"field__box")]');
  await urlBox.locator('button.field__paste').click();
  await page.waitForTimeout(400);
  uiFlow.pastedValue = await page.inputValue('#sub-url');
  uiFlow.clipboardBridgeValue = await page.evaluate(() => window.dizo.readClipboard());
  await page.locator('.form__disclosure').click();
  await page.waitForTimeout(400);
  const allowSwitch = page.getByRole('switch', { name: /Allow HTTP|Разрешить HTTP/i });
  await allowSwitch.click();
  uiFlow.allowHttpChecked = await allowSwitch.getAttribute('aria-checked');
  await page.locator('#sub-url').locator('xpath=ancestor::div[contains(@class,"form")]').locator('button.btn--primary').click();
  await page.waitForSelector('#sub-url', { state: 'detached', timeout: 20_000 });
  uiFlow.sheetClosed = true;
  await page.waitForTimeout(500);
  const b = await page.evaluate(() => window.dizo.bootstrap());
  uiFlow.serversAfterUiAdd = b.servers.length;
  uiFlow.subscriptionsAfterUiAdd = b.subscriptions.length;
} catch (e) {
  uiFlow.error = String(e && e.stack ? e.stack : e);
}

const runCases = async (label, cases) =>
  page.evaluate(
    async ({ cases, label }) => {
      const bridge = window.dizo;
      const out = { bridge: !!bridge, cases: {} };
      if (!bridge) return out;
      for (const c of cases) {
        try {
          const res = await bridge.command({ type: 'addSubscription', input: c.input });
          out.cases[`${label}:${c.name}`] = res.ok ? { ok: true, data: res.data ?? null } : { ok: false, error: res.error };
        } catch (e) {
          out.cases[`${label}:${c.name}`] = { threw: String(e) };
        }
      }
      return out;
    },
    { cases, label },
  );

const makeCases = (localBase, prefix) => [
  { name: 'local-http-allowed', input: { url: `${localBase}/sub`, name: `${prefix}Local`, allowInsecureHttp: true } },
  { name: 'local-http-blocked', input: { url: `${localBase}/sub`, name: `${prefix}Blocked`, allowInsecureHttp: false } },
  { name: 'local-redirect', input: { url: `${localBase}/redir`, name: `${prefix}Redir`, allowInsecureHttp: true } },
  { name: 'local-gzip-happ', input: { url: `${localBase}/gzip`, name: `${prefix}GzipHapp`, allowInsecureHttp: true, userAgentPreset: 'happ' } },
  { name: 'local-redirect-gzip-happ', input: { url: `${localBase}/redir-gzip`, name: `${prefix}RedirGzipHapp`, allowInsecureHttp: true, userAgentPreset: 'incy' } },
  { name: 'public-https-fixture', input: { url: 'https://raw.githubusercontent.com/doctorBax/dizo/master/tests/fixtures/subscription-test.txt', name: `${prefix}GitHubHTTPS` } },
  { name: 'https-html-not-sub', input: { url: 'https://example.com/', name: `${prefix}Html` } },
  { name: 'https-self-signed', input: { url: 'https://self-signed.badssl.com/', name: `${prefix}SelfSigned` } },
  { name: 'https-dns-fail', input: { url: 'https://does-not-exist.invalid/sub', name: `${prefix}DnsFail` } },
];

const ui = {};
// Analytics: the error-report toggle must start off; turn it on so the error cases below report
// to the HTTPS collector, then turn it back off.
ui.analytics = await page.evaluate(async () => {
  const bridge = window.dizo;
  const before = await bridge.bootstrap();
  const on = await bridge.command({ type: 'updateSettings', patch: { sendErrorReports: true } });
  return { defaultOff: before.settings?.sendErrorReports === false, enableOk: !!on.ok };
});
ui.normal = await runCases('node', makeCases(localBase, 'Node'));
await page.waitForTimeout(2500);
// Force the middle fallback (Electron ClientRequest / system-proxy-aware Chromium stack).
await app.evaluate(() => {
  process.env.DIZO_DIAG_SKIP_NODE = '1';
  delete process.env.DIZO_DIAG_SKIP_NET;
  return true;
});
ui.netFallback = await runCases('net', makeCases(localBase, 'Net'));
await page.waitForTimeout(2500);
// Force the last-resort /usr/bin/curl fallback.
await app.evaluate(() => {
  process.env.DIZO_DIAG_SKIP_NODE = '1';
  process.env.DIZO_DIAG_SKIP_NET = '1';
  return true;
});
ui.curlFallback = await runCases('curl', makeCases(localBase, 'Curl'));
await page.waitForTimeout(2500);
await app.evaluate(() => {
  delete process.env.DIZO_DIAG_SKIP_NODE;
  delete process.env.DIZO_DIAG_SKIP_NET;
  return true;
});
const offRes = await page.evaluate(() => window.dizo.command({ type: 'updateSettings', patch: { sendErrorReports: false } }));
ui.analytics.disableOk = !!offRes.ok;

ui.final = await page.evaluate(async () => {
  const bridge = window.dizo;
  const out = {};
  try {
    const b2 = await bridge.bootstrap();
    out.after = { subscriptions: b2.subscriptions?.length ?? 0, servers: b2.servers?.length ?? 0 };
  } catch (e) {
    out.afterError = String(e);
  }
  try {
    const logs = await bridge.command({ type: 'getLogs' });
    const lines = Array.isArray(logs.data) ? logs.data : [];
    out.appLogs = lines.filter((l) => /subscription|fetch|error/i.test(`${l.level} ${l.text ?? l.message ?? l.msg ?? ''}`)).slice(-40);
  } catch (e) {
    out.logsError = String(e);
  }
  return out;
});

console.log(JSON.stringify({ ...result, uiFlow, ui, mainStdout, mainStderr }, null, 2));
await app.close();
server.close();
