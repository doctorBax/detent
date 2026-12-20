#!/usr/bin/env node
// Runs inside a macOS Sequoia GitHub Actions runner: launches the packaged Dizo.app through
// Playwright's Electron driver and probes the network stacks from its main process.
// Usage: node scripts/macos-net-diag.mjs /Volumes/Dizo/Dizo.app
import { _electron as electron } from 'playwright-core';

const appPath = process.argv[2];
if (!appPath) {
  console.error('usage: node scripts/macos-net-diag.mjs /path/to/Dizo.app');
  process.exit(2);
}
const executablePath = `${appPath}/Contents/MacOS/Dizo`;
const urls = [
  'https://example.com/',
  'https://api.github.com/repos/doctorBax/dizo/releases/latest',
  'https://govpn.su/',
];

const app = await electron.launch({
  executablePath,
  args: [],
  env: { ...process.env, DIZO_DIAG: '1' },
  timeout: 60_000,
});

const result = await app.evaluate(async ({ app, net }) => {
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
});

console.log(JSON.stringify(result, null, 2));
void urls;
await app.close();
