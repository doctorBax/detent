#!/usr/bin/env node
// Exercises the Android WebView bundle in desktop Chrome with a mocked DizoNative bridge.
// The Android UI is the desktop React app (src/App.tsx) wired to the Android DizoBridge
// adapter (android/web/src/bridge.ts): this suite drives that exact UI and checks everything the
// bridge hands to libbox (configs, probes) as well as settings, stats, failover, backup and menus.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const WEB_ROOT = path.join(ROOT, 'android', 'build', 'assets');
const CHROME = [
  process.env.CHROME_PATH,
  'C:\\Users\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) {
  console.error('Chrome not found');
  process.exit(1);
}
if (!fs.existsSync(path.join(WEB_ROOT, 'web', 'app.js'))) {
  console.error('android/build/assets/web/app.js missing — run `npm run dist:android` first');
  process.exit(1);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = path.normalize(path.join(WEB_ROOT, decodeURIComponent(u.pathname)));
  if (!p.startsWith(WEB_ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    res.writeHead(404);
    res.end('nf');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const URL_BASE = `http://127.0.0.1:${PORT}/web/index.html`;

const results = [];
let current = '';
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
};
async function step(name, fn) {
  current = name;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: String(e.message || e) });
    console.log(`  FAIL ${name}: ${e.message || e}`);
    throw e;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const URLINFO = { upload: '0', download: '1073741824', total: '10737418240', expire: '1893456000' };
const SUB_BODY = ['aes-128-gcm:pw1', 'aes-128-gcm:pw2'].map((v, i) => `ss://${b64(v)}@203.0.113.${5 + i}:8388#${i === 0 ? 'Тест-Один' : '🇩🇪 Берлин'}`).join('\n');
const SUB_B64 = b64(SUB_BODY);
const VLESS = 'vless://11111111-2222-3333-4444-555555555555@a.example.com:443?security=tls&sni=a.example.com&type=ws&path=%2Fws#🇩🇪 Германия';
const HYSTERIA = 'hysteria2://secret@hy.example.com:443?sni=hy.example.com#🇳🇱 Нидерланды';

const makeConn = (id, host, port, network, down, up, rule = 'final') => ({
  id,
  metadata: { network, host, destinationIP: '203.0.113.50', destinationPort: port },
  chains: ['proxy', 's1'],
  rule,
  rulePayload: '',
  download: down,
  upload: up,
  start: new Date().toISOString(),
});
const INIT_CONNS = [makeConn('c1', 'example.org', 443, 'tcp', 2048, 1024), makeConn('c2', 'dns.example', 53, 'udp', 512, 256, 'dns')];

const MOCK_INIT = `
(() => {
  const test = {
    httpCalls: [], vpnStarts: [], vpnStops: 0, probes: [], deletes: [], clipboard: '', healthFail: false, serverNames: [], updateInstalls: [],
    connections: ${JSON.stringify(INIT_CONNS)}, downloadTotal: 1073741824, uploadTotal: 52428800,
    themes: [], openUrls: [], exited: false,
    info: { version: '0.1.16', coreVersion: '1.14.9', filesDir: '/data/user/0/com.dizo.app/files', sdkInt: 34, locale: 'ru-RU', model: 'Mock' },
  };
  window.__test = test;
  window.__dizoTestHooks = { healthFirstMs: 150, healthIntervalMs: 500, healthRetryMs: 40, failoverCooldownMs: 0, trafficPollMs: 120, networkCooldownMs: 700, waitingRetryMs: 600 };
  const emit = (type, obj) => setTimeout(() => window.__dizoFromNative && window.__dizoFromNative(type, JSON.stringify(obj)), 15);
  window.__mockEmit = emit;
  window.DizoNative = {
    getInfo() { return JSON.stringify(test.info); },
    httpFetch(id, url, headersJson, timeoutMs) {
      const headers = JSON.parse(headersJson);
      if (url.includes('/connections')) {
        test.httpCalls.push({ id, url, headers, timeoutMs, kind: 'api' });
        emit('http', { id, status: 200, headers: {}, body: JSON.stringify({ connections: test.connections, downloadTotal: test.downloadTotal, uploadTotal: test.uploadTotal }) });
        return;
      }
      if (url.includes('generate_204')) {
        if (test.healthFail) { setTimeout(() => emit('http', { id, error: 'timeout' }), 10); return; }
        test.httpCalls.push({ id, url, headers, timeoutMs, kind: 'health' });
        emit('http', { id, status: 204, headers: {}, body: '' });
        return;
      }
      if (url.includes('api.github.com/repos/doctorBax/dizo/releases/latest')) {
        test.httpCalls.push({ id, url, headers, timeoutMs, kind: 'update' });
        emit('http', { id, status: 200, headers: {}, body: JSON.stringify({
          tag_name: 'v9.9.9',
          html_url: 'https://github.com/doctorBax/dizo/releases/tag/v9.9.9',
          assets: [{ name: 'Dizo-android-9.9.9.apk', browser_download_url: 'https://github.com/doctorBax/dizo/releases/download/v9.9.9/Dizo-android-9.9.9.apk', size: 123456 }],
        }) });
        return;
      }
      test.httpCalls.push({ id, url, headers, timeoutMs, kind: 'sub' });
      emit('http', { id, status: 200, headers: { 'profile-title': 'base64:${b64('Моя подписка')}', 'subscription-userinfo': 'upload=${URLINFO.upload}; download=${URLINFO.download}; total=${URLINFO.total}; expire=${URLINFO.expire}', 'profile-update-interval': '12', 'content-type': 'text/plain' }, body: ${JSON.stringify(SUB_B64)} });
    },
    httpDelete(id, url, headersJson, timeoutMs) {
      test.deletes.push({ url, headers: JSON.parse(headersJson), timeoutMs });
      if (url.includes('/connections/')) {
        const cid = decodeURIComponent(url.split('/connections/')[1]);
        test.connections = test.connections.filter((c) => c.id !== cid);
      } else if (url.endsWith('/connections')) {
        test.connections = [];
      }
      emit('http', { id, status: 204, headers: {}, body: '' });
    },
    copyToClipboard(text) { test.clipboard = text; },
    readClipboard() { return test.clipboard || ''; },
    openUrl(url) { test.openUrls.push(url); },
    setTheme(dark) { test.themes.push(dark); },
    setServerName(name) { if (test.serverNames[test.serverNames.length - 1] !== name) test.serverNames.push(name); },
    vpnStart(id, config, clashPort, killSwitch) {
      test.vpnStarts.push({ id, config: JSON.parse(config), clashPort, killSwitch: !!killSwitch });
      emit('vpn', { state: 'connecting', since: null, error: null });
      setTimeout(() => emit('vpn', { state: 'connected', since: Date.now(), error: null }), 60);
    },
    vpnStop() { test.vpnStops++; setTimeout(() => emit('vpn', { state: 'disconnected', since: null, error: null }), test.vpnStopDelayMs ?? 25); },
    vpnStatus() { return JSON.stringify({ state: 'disconnected', since: null, error: null }); },
    probeStart(id, config, clashPort, secret, targetsJson) {
      const targets = JSON.parse(targetsJson);
      test.probes.push({ id, config: JSON.parse(config), clashPort, secret, targets });
      const step = test.probeStepMs ?? 20;
      targets.targets.forEach((t, i) => setTimeout(() => emit('probe', { id, tag: t.tag, serverId: t.id, ms: 40 + i * 80 }), 25 + i * step));
      setTimeout(() => emit('probeDone', { id }), 25 + targets.targets.length * step + 20);
    },
    listApps() {
      return JSON.stringify([
        { name: 'org.telegram.messenger', label: 'Telegram', icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' },
        { name: 'com.example.bank', label: 'Мой Банк', icon: '' },
      ]);
    },
    installUpdate(url) { test.updateInstalls.push(url); },
    exitApp() { test.exited = true; },
  };
})();`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push('console: ' + m.text());
});
await page.addInitScript(MOCK_INIT);

const txt = async (sel) => (await page.locator(sel).first().innerText()).trim();
const click = (sel) => page.locator(sel).first().click();
const seg = (label) => page.locator('.segmented__item').filter({ hasText: new RegExp('^' + label + '$') });
const tab = (i) => page.locator('.tabbar__item').nth(i);
const back = () => click('.push__back');
const openSection = async (label) => {
  await page.locator('.settings .row-tap').filter({ hasText: label }).first().click();
  await page.waitForSelector('.push__title');
};
const routingOption = (i) => page.locator('.row-tap[role="radio"]').nth(i);
const waitTitle = (text, timeout = 5000) => waitFor(async () => (await txt('.push__title')) === text, 'title ' + text, timeout);
async function waitFor(fn, label, timeout = 5000) {
  const t0 = Date.now();
  for (;;) {
    try {
      if (await fn()) return;
    } catch {
      /* retry */
    }
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for: ${label}`);
    await sleep(30);
  }
}
const probeDone = () => waitFor(async () => (await page.locator('.probing').count()) === 0 && !(await page.locator('.srv-toolbar .chip').filter({ hasText: /^Пинг \d/ }).count()), 'probe finished', 6000);

try {
  await page.goto(URL_BASE);
  await page.waitForSelector('.home__inner--empty');

  await step('1. Android runs the desktop UI: empty Home, no titlebar wordmark, 3 tabs', async () => {
    assert((await txt('.empty__title')) === 'Нет серверов', 'empty title');
    const tabs = await page.locator('.tabbar__item').allInnerTexts();
    assert(tabs.map((s) => s.trim()).join('|') === 'Главная|Статистика|Настройки', `tabs: ${tabs.join('|')}`);
    assert((await page.locator('.titlebar__brand').count()) === 0, 'no titlebar wordmark on phones');
    assert((await page.evaluate(() => window.__dizoPlatform)) === 'android', 'platform marker set');
    assert((await page.locator('.titlebar__auto').count()) === 1, 'failover auto chip on titlebar');
    assert(await page.evaluate(() => document.documentElement.classList.contains('vt-supported')), 'View Transitions navigation active');
    assert((await page.locator('.tabbar__pill').count()) === 1, 'single sliding tab indicator');
  });

  await step('2. add subscription through the desktop sheet: HTTP refused, advanced switches, Happ-compatible headers + HWID', async () => {
    await click('.home__inner--empty .btn');
    await page.waitForSelector('#sub-url');
    // Same sheet as desktop minus the desktop-only "File" tab.
    const sheetTabs = (await page.locator('.sheet .segmented__item').allInnerTexts()).map((s) => s.trim());
    assert(sheetTabs.join('|') === 'Подписка|Ссылки|Вручную', `sheet tabs: ${sheetTabs.join('|')}`);
    assert((await page.locator('.scrim').evaluate((el) => el.tagName)) === 'BUTTON', 'sheet scrim is a real button');
    assert(await page.evaluate(() => !!document.activeElement?.closest('.sheet')), 'focus moves into the sheet');
    await page.fill('#sub-url', 'http://sub.example/sub');
    await page.locator('.sheet .btn--primary').click();
    await waitFor(async () => (await txt('.field__error')).includes('Ссылка без TLS запрещена'), 'http blocked inline error');
    assert((await page.locator('.sheet').count()) === 1, 'sheet stays open after validation error');
    assert((await page.evaluate(() => window.__test.httpCalls.filter((c) => c.kind === 'sub').length)) === 0, 'no request made');
    await page.fill('#sub-url', 'sub.example/sub');
    await page.locator('.form__disclosure').click();
    await page.locator('.switch[aria-label="Разрешить HTTP"]').click();
    assert((await page.locator('.switch[aria-label="Передавать HWID"]').getAttribute('aria-checked')) === 'true', 'send HWID defaults on');
    assert((await page.locator('#sub-int').inputValue()) === '24', 'auto-update interval defaults to 24 h');
    await page.locator('.sheet .btn--primary').click();
    await waitFor(async () => (await page.locator('.srv-row').count()) === 2, 'two server rows after add');
    await waitFor(async () => (await page.locator('.sheet').count()) === 0, 'sheet closes on success');
    // Adding from empty Home pushes the Servers screen behind the sheet (desktop behaviour).
    assert((await txt('.push__title')) === 'Серверы', 'servers screen pushed');
  });

  await step('3. subscription headers/HWID, rows, quota, probe keep-alive config/targets', async () => {
    const call = await page.evaluate(() => window.__test.httpCalls.find((c) => c.kind === 'sub'));
    assert(call.url === 'https://sub.example/sub', `normalized url: ${call.url}`);
    assert(/^Happ\/4\.11\.2\/Windows\/Dizo\/0\.1\.16\//.test(call.headers['User-Agent']), `UA: ${call.headers['User-Agent']}`);
    assert(!Object.keys(call.headers).some((k) => k.toLowerCase() === 'accept-encoding'), 'accept-encoding left to HttpURLConnection for transparent gzip');
    assert(typeof call.headers['x-hwid'] === 'string' && call.headers['x-hwid'].length === 16, 'hwid header sent');
    assert((await txt('.sub-head__name')) === 'Моя подписка', 'title from profile-title base64');
    const meta = await txt('.sub-head__usage-text');
    assert(meta.includes('1,00 ГБ') && meta.includes('10,0 ГБ'), `quota line: ${meta}`);
    const names = (await page.locator('.srv-row__name').allInnerTexts()).map((s) => s.trim());
    assert(names.join('|') === 'Тест-Один|Берлин', `row titles: ${names.join('|')}`);
    const storedSub = await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).subscriptions[0]);
    assert(storedSub.autoUpdate === true && storedSub.updateIntervalMin === 720, `subscription autoUpdate/interval: ${JSON.stringify({ a: storedSub.autoUpdate, i: storedSub.updateIntervalMin })}`);
    await waitFor(async () => (await page.evaluate(() => window.__test.probes.length)) === 1, 'probe started on add');
    const probe = await page.evaluate(() => window.__test.probes[0]);
    assert(probe.config.route && probe.config.route.final === 'proxy', 'probe config final=proxy');
    assert(probe.config.experimental && probe.config.experimental.clash_api.external_controller === `127.0.0.1:${probe.clashPort}`, 'probe config has clash_api');
    const inb = probe.config.inbounds;
    assert(Array.isArray(inb) && inb.length === 2, `probe has one mixed inbound per target: ${JSON.stringify(inb)}`);
    assert(inb.every((i) => i.type === 'mixed' && i.listen === '127.0.0.1' && i.listen_port >= 41000), `probe mixed inbounds: ${JSON.stringify(inb)}`);
    const ports = inb.map((i) => i.listen_port);
    assert(ports[0] !== ports[1] && ports.every((p) => p !== probe.clashPort), `distinct localhost ports: ${ports}`);
    const sel = probe.config.outbounds[0];
    assert(sel.type === 'selector' && sel.tag === 'proxy' && sel.outbounds.length === 3, `selector: ${JSON.stringify(sel).slice(0, 120)}`);
    assert(probe.config.outbounds.some((o) => o.type === 'shadowsocks' && o.server === '203.0.113.5'), 'ss outbound A present');
    assert(probe.targets.targets.length === 2, 'two probe targets');
    assert(probe.targets.url === 'https://www.gstatic.com/generate_204', 'probe url');
    const t0 = probe.targets.targets[0];
    assert(typeof t0.id === 'string' && typeof t0.tag === 'string' && t0.tag.length > 0 && !('tcp' in t0), `keep-alive target: ${JSON.stringify(t0)}`);
    const kaRules = probe.config.route.rules.slice(0, 2);
    assert(probe.targets.targets.every((t, i) => t.proxyPort === inb[i].listen_port && kaRules[i].inbound[0] === inb[i].tag && kaRules[i].action === 'route' && kaRules[i].outbound === t.tag), `inbound→outbound rules: ${JSON.stringify(kaRules)} / ${JSON.stringify(probe.targets.targets)}`);
    await waitFor(async () => (await page.locator('.srv-row__ping').first().innerText()).trim() === '40 мс', 'row ping A');
    await waitFor(async () => (await page.locator('.srv-row__ping').nth(1).innerText()).trim() === '120 мс', 'row ping B');
    await probeDone();
  });

  await step('4. Home: selected server + ping caption without duplicated value; connect builds tun config; timer runs', async () => {
    await click('.push__back');
    await page.waitForSelector('.round-ctl');
    assert((await txt('.server-card__name')) === 'Тест-Один', 'card shows first server');
    assert((await txt('.ping-readout__num')) === '40', 'ping readout uses row ping');
    const caption = await txt('.ping-readout__caption');
    assert(caption.includes('пинг') && !/\b40\b/.test(caption) && !caption.includes('мс'), `caption never repeats the ms value: ${caption}`);
    assert(!caption.includes('·'), `ping caption has no template punctuation: ${caption}`);
    assert((await txt('.home__state-text')) === 'Отключено', 'disconnected label');
    assert((await page.locator('.round-ctl').getAttribute('data-orb')) === 'idle', 'idle orb when disconnected');
    assert((await page.evaluate(() => document.querySelector('.round-ctl__orb--idle stop')?.getAttribute('stop-color'))) === '#55565d', 'idle orb is grey');
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'connected label');
    const notifServer = await page.evaluate(() => window.__test.serverNames[window.__test.serverNames.length - 1]);
    assert(typeof notifServer === 'string' && notifServer.length > 0, 'native notification receives selected server name: ' + notifServer);
    const vs = await page.evaluate(() => window.__test.vpnStarts[0]);
    const cfg = vs.config;
    assert(cfg.inbounds.length === 1 && cfg.inbounds[0].type === 'tun', 'tun inbound');
    assert(cfg.inbounds[0].interface_name === undefined, 'interface_name stripped for Android');
    assert(cfg.route.find_process === true, 'find_process enabled for package_name app rules');
    assert(cfg.route.final === 'proxy', 'route final proxy');
    assert(cfg.route.auto_detect_interface === true, 'auto_detect_interface');
    assert(cfg.dns.servers.some((s) => s.tag === 'dns-remote' && s.type === 'https'), 'remote DoH dns');
    assert(cfg.experimental.clash_api.external_controller === `127.0.0.1:${vs.clashPort}`, 'tunnel clash api');
    assert(cfg.experimental.cache_file && cfg.experimental.cache_file.path.endsWith('/cache.db'), 'cache_file path');
    const sel = cfg.outbounds[0];
    assert(sel.type === 'selector' && sel.default.startsWith('s-'), `selector default: ${sel.default}`);
    const aTag = sel.outbounds.find((t) => typeof t === 'string' && t !== 'direct');
    assert(sel.default === aTag, 'default = first server');
    assert((await page.locator('.round-ctl').getAttribute('data-tone')) === 'connected', 'connected tone');
    assert((await page.locator('.round-ctl').getAttribute('data-orb')) === 'active', 'active orb while connected');
    const orb = await page.evaluate(() => ({
      sphere: document.querySelectorAll('.round-ctl__orb').length,
      canvas: document.querySelectorAll('.round-ctl__overlay').length,
      ring: document.querySelectorAll('.round-ctl__ring').length,
      stop: document.querySelector('.round-ctl__orb--active stop')?.getAttribute('stop-color'),
      fade: getComputedStyle(document.querySelector('.round-ctl__orb--active')).transitionDuration,
    }));
    assert(orb.sphere === 2 && orb.canvas === 2 && orb.ring === 0, `orb layers rendered without a permanent ring: ${JSON.stringify(orb)}`);
    assert(orb.stop === '#1fb24c', `active orb uses green accent palette: ${orb.stop}`);
    assert(orb.fade.includes('0.42s'), `orb cross-fades smoothly: ${orb.fade}`);
    const size = await page.evaluate(() => document.querySelector('.round-ctl').getBoundingClientRect().width);
    assert(Math.round(size) === 170, `orb control size: ${size}`);
    const t1 = await txt('.round-ctl__timer');
    assert(/^00:00:\d\d$/.test(t1), `timer format: ${t1}`);
    await waitFor(async () => (await txt('.round-ctl__timer')) !== t1, 'timer ticks', 3000);
  });

  await step('5. change server from Home card: pick in list → tunnel reloads with new default and returns Home; disconnect does not jump', async () => {
    await click('.server-card');
    await waitTitle('Серверы');
    assert((await txt('.push__title')) === 'Серверы', 'card opens Servers');
    assert((await txt('.srv-row--sel .srv-row__name')) === 'Тест-Один', 'current server highlighted');
    await page.locator('.srv-row').nth(1).click();
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === 2, 'second vpnStart');
    await page.waitForSelector('.home .round-ctl');
    const vs2 = await page.evaluate(() => window.__test.vpnStarts[1]);
    const def = vs2.config.outbounds[0].default;
    const member = vs2.config.outbounds.find((o) => o.tag === def);
    assert(member && member.type === 'shadowsocks' && member.server === '203.0.113.6', `selector default → second server (${def})`);
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'connected after switch');
    assert((await txt('.server-card__name')) === 'Берлин', 'card shows Berlin');
    assert((await txt('.ping-readout__num')) === '120', 'ping readout for B');
    await sleep(350); // let the screen-enter animation settle before measuring positions
    const topWhileConnected = await page.evaluate(() => ({
      card: document.querySelector('.server-card').getBoundingClientRect().top,
      ping: document.querySelector('.ping-readout').getBoundingClientRect().top,
    }));
    await page.evaluate(() => { window.__test.vpnStopDelayMs = 300; });
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключение…', 'disconnecting label');
    const topWhileDisconnecting = await page.evaluate(() => ({
      card: document.querySelector('.server-card').getBoundingClientRect().top,
      ping: document.querySelector('.ping-readout').getBoundingClientRect().top,
      sub: document.querySelector('.home__state-sub')?.textContent ?? '',
    }));
    assert(Math.abs(topWhileDisconnecting.card - topWhileConnected.card) < 0.5, 'card must not jump while disconnecting: ' + JSON.stringify([topWhileConnected, topWhileDisconnecting]));
    assert(Math.abs(topWhileDisconnecting.ping - topWhileConnected.ping) < 0.5, 'ping readout must not jump while disconnecting');
    assert(topWhileDisconnecting.sub === 'Берлин', `disconnecting keeps the server subtitle: ${topWhileDisconnecting.sub}`);
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключено', 'disconnected label');
    assert((await page.locator('.round-ctl').getAttribute('data-orb')) === 'idle', 'orb returns to idle');
    const topAfterDisconnect = await page.evaluate(() => document.querySelector('.server-card').getBoundingClientRect().top);
    assert(Math.abs(topAfterDisconnect - topWhileConnected.card) < 0.5, 'card returns to the same position after disconnect');
    await page.evaluate(() => { window.__test.vpnStopDelayMs = 25; });
    assert((await page.evaluate(() => window.__test.vpnStops)) === 1, 'vpnStop called once');
  });

  await step('6. import links (vless + hysteria2): 4 servers, all pinged with keep-alive through proxy', async () => {
    await click('.server-card');
    await page.waitForSelector('.push__title');
    await click('.push__actions .icon-btn');
    await page.waitForSelector('.sheet');
    await seg('Ссылки').click();
    await page.waitForSelector('#links-ta');
    await page.fill('#links-ta', `${VLESS}\n${HYSTERIA}`);
    await page.locator('.sheet .btn--primary').click();
    await waitFor(async () => (await page.locator('.srv-row').count()) === 4, 'four server rows');
    await waitFor(async () => (await page.locator('.sheet').count()) === 0, 'sheet closed');
    await waitFor(async () => (await page.evaluate(() => window.__test.probes.length)) === 2, 'probe #2');
    const probe2 = await page.evaluate(() => window.__test.probes[1]);
    const targets = probe2.targets.targets;
    assert(targets.length === 4, `four targets: ${targets.length}`);
    assert(targets.every((t) => typeof t.id === 'string' && typeof t.tag === 'string' && !('tcp' in t) && t.proxyPort > 0), `all keep-alive targets: ${JSON.stringify(targets)}`);
    assert(probe2.config.inbounds.length === 4 && probe2.config.inbounds.every((i) => i.type === 'mixed' && i.listen === '127.0.0.1'), '4 mixed inbounds');
    assert(targets.every((t) => probe2.config.inbounds.some((i) => i.listen_port === t.proxyPort)), 'target ports match inbounds');
    const outbounds = probe2.config.outbounds;
    assert(outbounds.some((o) => o.type === 'hysteria2' && o.server === 'hy.example.com'), 'hysteria2 outbound present');
    assert(outbounds.some((o) => o.type === 'vless' && o.server === 'a.example.com'), 'vless outbound present');
    assert(probe2.config.outbounds[0].outbounds.length === 5, 'selector lists 4 servers + direct');
    await probeDone();
    const pings = (await page.locator('.srv-row__ping').allInnerTexts()).map((s) => s.trim());
    assert(pings.join('|') === '40 мс|120 мс|200 мс|280 мс', `row pings: ${pings.join('|')}`);
    const names = (await page.locator('.srv-row__name').allInnerTexts()).map((s) => s.trim());
    assert(names.join('|') === 'Тест-Один|Берлин|Германия|Нидерланды', `row titles: ${names.join('|')}`);
  });

  await step('6b. probe results streaming in do not wipe the add sheet or its inputs', async () => {
    await page.evaluate(() => { window.__test.probeStepMs = 160; });
    await page.locator('.srv-toolbar .chip').filter({ hasText: /^Пинг/ }).click();
    await waitFor(async () => (await page.locator('.srv-toolbar .chip').filter({ hasText: /^Пинг \d/ }).count()) === 1, 'probing indicator');
    await click('.push__actions .icon-btn');
    await page.waitForSelector('#sub-url');
    await page.fill('#sub-url', 'typed.example/sub');
    await page.fill('#sub-name', 'Keep me');
    await sleep(900);
    assert((await page.inputValue('#sub-url')) === 'typed.example/sub', 'url input survives probe events');
    assert((await page.inputValue('#sub-name')) === 'Keep me', 'name input survives probe events');
    assert((await page.locator('.sheet').count()) === 1, 'sheet stays open while probing');
    const pings = (await page.locator('.srv-row__ping').allInnerTexts()).map((s) => s.trim());
    assert(pings.slice().sort().join('|') === '120 мс|200 мс|280 мс|40 мс', `row pings updated: ${pings.join('|')}`);
    await probeDone();
    await click('.sheet .icon-btn[aria-label="Закрыть"]');
    await waitFor(async () => (await page.locator('.sheet').count()) === 0, 'sheet closed');
    await page.evaluate(() => { window.__test.probeStepMs = 20; });
  });

  await step('7. settings sections (desktop-only rows hidden on Android): connection switches, routing modes, accent palette, theme, placement, EN/RU, rules, logs', async () => {
    await click('.push__back');
    await page.waitForSelector('.round-ctl');
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    assert((await txt('.settings__title')) === 'Настройки', 'settings title');
    const rootBody = await txt('.settings');
    assert(!rootBody.includes('Системный прокси') && !rootBody.includes('Запускать при входе') && !rootBody.includes('Сворачивать в трей') && !rootBody.includes('Приложение'), 'desktop-only sections/rows hidden on Android');
    assert((await page.locator('.settings .row-tap').count()) === 5, 'five settings sections on Android (no Application)');
    assert((await page.locator('.settings .row-tap .switch').count()) === 0, 'root settings has no switches');
    const foot = (await page.locator('.settings__footer span').allInnerTexts()).map((s) => s.trim());
    assert(foot.join('|') === 'Dizo|sing-box|MIT' && !(await txt('.settings__footer')).includes('·'), 'footer is plain text without middots');
    // Connection section: kill switch, auto-reconnect, failover, inspector
    await openSection('Подключение');
    assert((await txt('.push__title')) === 'Подключение', 'connection section open');
    assert((await page.locator('.row-tap .switch').count()) === 4, 'four connection switches (kill switch, auto-reconnect, failover, inspector)');
    assert((await page.locator('.settings-push .segmented').count()) === 0, 'no proxy/TUN mode segment on Android');
    await page.locator('.switch[aria-label="Kill switch"]').click();
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.killSwitch)) === true, 'killSwitch persisted true');
    await page.locator('.switch[aria-label="Авто-переподключение"]').click();
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.autoReconnect)) === false, 'autoReconnect persisted false');
    await page.locator('.switch[aria-label="Авто-переподключение"]').click();
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.autoReconnect)) === true, 'autoReconnect restored true');
    await back();
    await page.waitForSelector('.settings__title');
    // Routing section: four mode rows, active check, Applications row is available on Android too
    await openSection('Маршрутизация');
    assert((await txt('.push__title')) === 'Маршрутизация', 'routing section open');
    assert((await page.locator('.row-tap[role="radio"]').count()) === 4, 'four routing modes');
    const modeLabels = (await page.locator('.row-tap[role="radio"] .row-tap__label').allInnerTexts()).map((s) => s.split('\n')[0].trim());
    assert(modeLabels.join('|') === 'Умный|Весь трафик|По правилам|Из подписки', 'routing mode labels: ' + modeLabels.join('|'));
    assert((await routingOption(0).getAttribute('aria-checked')) === 'true', 'smart checked by default');
    assert((await txt('.settings-push')).includes('Приложения'), 'Applications row available on Android');
    await back();
    await page.waitForSelector('.settings__title');
    // Appearance section: theme, accent palette, placement, language
    await openSection('Внешний вид');
    assert((await txt('.push__title')) === 'Внешний вид', 'appearance section open');
    const segs = (await page.locator('.settings-push .segmented').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
    assert(segs[0] === 'Авто Тёмная Светлая', `theme labels: ${segs[0]}`);
    assert(segs[1] === 'Сверху Снизу', `placement labels: ${segs[1]}`);
    assert(segs[2] === 'Система RU EN', `language labels: ${segs[2]}`);
    assert((await page.locator('.accent-swatch').count()) === 6, 'six accent swatches');
    // accent palette: green → blue → mono → green
    const invBg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--invert-bg').trim());
    assert((await invBg()) === '#30d158', `invert-bg green: ${await invBg()}`);
    await page.locator('.accent-swatch[data-swatch="blue"]').click();
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.accent)) === 'blue', 'accent blue applied');
    assert((await invBg()) === '#3f9eff', `invert-bg blue: ${await invBg()}`);
    assert((await page.locator('.titlebar__mark').count()) === 0, 'titlebar stays dry text when accent changes');
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.accentColor)) === 'blue', 'accentColor blue persisted');
    await page.locator('.accent-swatch[data-swatch="mono"]').click();
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.accent)) === 'mono', 'accent mono applied');
    assert((await invBg()) === '#f5f5f7', `invert-bg mono: ${await invBg()}`);
    assert((await page.evaluate(() => document.documentElement.dataset.greenAccent)) === 'false', 'legacy greenAccent mirror false for mono');
    await page.locator('.accent-swatch[data-swatch="green"]').click();
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.accent)) === 'green', 'accent green applied');
    assert((await invBg()) === '#30d158', 'invert-bg back to green');
    // theme light
    await seg('Светлая').click();
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'light theme applied');
    const lightBg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    assert(lightBg === '#ffffff', `light --bg: ${lightBg}`);
    await seg('Тёмная').click();
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'dark theme restored');
    // placement thumb → Home shows capsule at the bottom
    await seg('Снизу').click();
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await page.waitForSelector('.home--thumb .capsule-ctl');
    assert((await page.locator('.round-ctl').count()) === 0, 'no round control in thumb layout');
    // Thumb ("Снизу") layout: the stack is bottom-anchored, so nothing may appear/disappear
    // (like the hint under the capsule) while disconnecting — otherwise everything jumps up.
    await page.evaluate(() => { window.__test.vpnStopDelayMs = 300; });
    await click('.capsule-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'thumb connected');
    await sleep(450);
    const thumbPos = () =>
      page.evaluate(() =>
        Object.fromEntries(
          ['.home__state', '.home__ping', '.server-card', '.capsule-ctl'].map((s) => {
            const r = document.querySelector(s).getBoundingClientRect();
            return [s, Math.round(r.top * 10) / 10];
          }),
        ),
      );
    const thumbConn = await thumbPos();
    await click('.capsule-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключение…', 'thumb disconnecting');
    assert((await page.locator('.home__hint').count()) === 0, 'no hint under the capsule while disconnecting');
    const thumbDisc = await thumbPos();
    for (const k of Object.keys(thumbConn)) {
      assert(Math.abs(thumbDisc[k] - thumbConn[k]) < 0.5, `thumb layout must not jump while disconnecting (${k}): ${JSON.stringify([thumbConn, thumbDisc])}`);
    }
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключено', 'thumb disconnected');
    const thumbOff = await thumbPos();
    for (const k of Object.keys(thumbConn)) {
      assert(Math.abs(thumbOff[k] - thumbConn[k]) < 0.5, `thumb layout returns to the same position (${k}): ${JSON.stringify([thumbConn, thumbOff])}`);
    }
    await page.evaluate(() => { window.__test.vpnStopDelayMs = 25; });
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Внешний вид');
    await seg('Сверху').click();
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await page.waitForSelector('.home .round-ctl');
    // English + back to Russian
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Внешний вид');
    await seg('EN').click();
    await waitFor(async () => (await txt('.push__title')) === 'Appearance', 'english section title');
    await back();
    await waitFor(async () => (await txt('.settings__title')) === 'Settings', 'english title');
    const tabsEn = (await page.locator('.tabbar__item').allInnerTexts()).map((s) => s.trim());
    assert(tabsEn.join('|') === 'Home|Statistics|Settings', `english tabs: ${tabsEn.join('|')}`);
    const sectionsEn = (await page.locator('.settings .row-tap__label').allInnerTexts()).map((s) => s.trim());
    assert(sectionsEn.join('|') === 'Connection|Routing|Appearance|Data & diagnostics|About', 'english sections: ' + sectionsEn.join('|'));
    await page.locator('.settings .row-tap').filter({ hasText: 'Appearance' }).click();
    await page.waitForSelector('.push__title');
    await seg('RU').click();
    await waitFor(async () => (await txt('.push__title')) === 'Внешний вид', 'russian section title');
    await back();
    await waitFor(async () => (await txt('.settings__title')) === 'Настройки', 'russian title restored');
    // rules screen (Settings → Routing → Active rules)
    await openSection('Маршрутизация');
    await page.locator('.row-tap').filter({ hasText: 'Активные правила' }).click();
    await waitTitle('Активные правила');
    assert((await txt('.push__title')) === 'Активные правила', 'rules screen');
    assert((await page.locator('.rule-row:not(.rule-row--plain)').count()) === 6, 'six routing rules (smart)');
    const ruleTitles = (await page.locator('.rule-row:not(.rule-row--plain) .rule-row__title').allInnerTexts()).map((x) => x.trim());
    assert(ruleTitles.join('|') === 'Локальные сети|Локальные имена|Реклама и трекеры|Российские домены|Российские IP|Всё остальное', 'rule titles: ' + ruleTitles.join('|'));
    assert(!(await page.locator('.rules-wrap').innerText()).toLowerCase().includes('приложения'), 'per-app rules section hidden on Android');
    // routing mode is switchable from the mode card: smart → all traffic → smart (via Settings row)
    assert((await page.locator('.rules-mode__value').innerText()).trim() === 'Умный', 'current routing mode is smart');
    await click('.rules-mode');
    await page.waitForSelector('.menu');
    const modeItems = (await page.locator('.menu__item').allInnerTexts()).map((x) => x.trim());
    assert(modeItems.join('|') === 'Умный|Весь трафик|По правилам|Из подписки', 'routing menu items: ' + modeItems.join('|'));
    assert((await page.locator('.menu__item').first().locator('.menu__check').count()) === 1, 'smart is checked in menu');
    await page.locator('.menu__item').filter({ hasText: 'Весь трафик' }).click();
    await waitFor(async () => (await page.locator('.menu').count()) === 0, 'mode menu closed');
    await waitFor(async () => (await page.locator('.rules-mode__value').innerText()).trim() === 'Весь трафик', 'mode label → Весь трафик');
    await waitFor(async () => (await page.locator('.rule-row:not(.rule-row--plain)').count()) === 3, 'three routing rules (all traffic)');
    const allTitles = (await page.locator('.rule-row:not(.rule-row--plain) .rule-row__title').allInnerTexts()).map((x) => x.trim());
    assert(allTitles.join('|') === 'Локальные сети|Локальные имена|Всё остальное', 'all-traffic rule titles: ' + allTitles.join('|'));
    const finalDetail = (await page.locator('.rule-row:not(.rule-row--plain)').last().locator('.rule-row__detail').innerText()).trim();
    assert(finalDetail === 'весь трафик через туннель', 'final rule detail in all mode: ' + finalDetail);
    assert(!(await page.locator('.rules-wrap').innerText()).includes('Наборы правил'), 'no rule sets in all-traffic mode');
    assert((await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.routingMode)) === 'all', 'routingMode=all persisted');
    await click('.push__back');
    await waitTitle('Маршрутизация');
    assert((await txt('.push__title')) === 'Маршрутизация', 'back from rules → routing section');
    assert((await routingOption(1).getAttribute('aria-checked')) === 'true', 'routing section reflects Весь трафик');
    assert((await routingOption(1).locator('.row-tap__check').count()) === 1, 'check mark on active mode');
    await routingOption(0).click();
    await waitFor(async () => (await routingOption(0).getAttribute('aria-checked')) === 'true', 'routing section back to Умный');
    assert((await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.routingMode)) === 'smart', 'routingMode=smart restored');
    // rules mode exposes per-rule switches
    await page.locator('.row-tap').filter({ hasText: 'Активные правила' }).click();
    await page.waitForSelector('.push__title');
    await click('.rules-mode');
    await page.waitForSelector('.menu');
    await page.locator('.menu__item').filter({ hasText: 'По правилам' }).click();
    await waitFor(async () => (await page.locator('.rules-mode__value').innerText()).trim() === 'По правилам', 'mode label → По правилам');
    await waitFor(async () => (await page.locator('.rule-row:not(.rule-row--plain)').count()) === 6, 'six routing rules (rules mode)');
    assert((await page.locator('.rule-row .switch').count()) === 3, 'three rule switches');
    assert((await page.locator('.rules-hint').count()) === 2, 'custom rules hint and rules toggle hint shown');
    assert((await page.locator('.rule-row .switch[aria-checked="true"]').count()) === 3, 'all rule switches on by default');
    await page.locator('.rule-row').filter({ hasText: 'Реклама и трекеры' }).locator('.switch').click();
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.rulesConfig))?.ads === false, 'rulesConfig.ads persisted false');
    await waitFor(async () => (await page.locator('.rule-row--off').count()) === 1, 'disabled rule row dimmed');
    const activeRuleSets = (await page.locator('.rule-row--plain .rule-row__title').allInnerTexts()).map((s) => s.trim());
    assert(activeRuleSets.includes('geosite-ru') && activeRuleSets.includes('geoip-ru') && !activeRuleSets.includes('geosite-ads'), 'active rule sets exclude disabled ads: ' + activeRuleSets.join('|'));
    assert((await page.locator('.rule-row .switch[aria-checked="true"]').count()) === 2, 'two rule switches remain on');
    await page.locator('.rule-row').filter({ hasText: 'Реклама и трекеры' }).locator('.switch').click();
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.rulesConfig))?.ads === true, 'rulesConfig.ads restored true');
    await waitFor(async () => (await page.locator('.rule-row--off').count()) === 0, 'no dimmed rows');
    await click('.rules-mode');
    await page.waitForSelector('.menu');
    await page.locator('.menu__item').filter({ hasText: 'Умный' }).click();
    await waitFor(async () => (await page.locator('.rules-mode__value').innerText()).trim() === 'Умный', 'mode back to Умный');
    await waitFor(async () => (await page.locator('.rule-row .switch').count()) === 0, 'smart has no rule switches');
    await click('.push__back');
    await waitTitle('Маршрутизация');
    assert((await txt('.push__title')) === 'Маршрутизация', 'back from rules → routing section again');
    assert((await routingOption(0).getAttribute('aria-checked')) === 'true', 'routing section back on Умный');
    await back();
    await page.waitForSelector('.settings__title');
    // logs screen via Data & diagnostics
    await openSection('Данные и диагностика');
    assert((await txt('.push__title')) === 'Данные и диагностика', 'data section open');
    assert((await txt('.settings-push')).includes('data/user/0/com.dizo.app/files'), 'data dir shown');
    await page.locator('.row-tap').filter({ hasText: 'Журнал ядра' }).click();
    await page.waitForSelector('.push__title');
    await waitFor(async () => (await page.locator('.log-line').count()) >= 2, 'log lines from bridge');
    await click('.push__back');
    await waitTitle('Данные и диагностика');
    assert((await txt('.push__title')) === 'Данные и диагностика', 'back from logs → data section');
    await back();
    await page.waitForSelector('.settings__title');
  });

  await step('8. stats: overview traffic totals, live connections via Clash API, close one/all, inspector toggle', async () => {
    await tab(0).click();
    await page.waitForSelector('.round-ctl');
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'connected');
    const vsKill = await page.evaluate(() => window.__test.vpnStarts[window.__test.vpnStarts.length - 1].killSwitch);
    assert(vsKill === true, 'kill switch flag passed to native vpnStart');
    // Active orb follows the selected accent live.
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Внешний вид');
    await page.locator('.accent-swatch[data-swatch="blue"]').click();
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.accent)) === 'blue', 'blue accent live');
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await waitFor(async () => (await page.evaluate(() => document.querySelector('.round-ctl')?.dataset.accent)) === 'blue', 'orb accent prop blue');
    assert((await page.evaluate(() => document.querySelector('.round-ctl__orb--active stop')?.getAttribute('stop-color'))) === '#3a95ea', 'active orb palette blue');
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Внешний вид');
    await page.locator('.accent-swatch[data-swatch="green"]').click();
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.accent)) === 'green', 'green accent restored');
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await waitFor(async () => (await page.evaluate(() => document.querySelector('.round-ctl__orb--active stop')?.getAttribute('stop-color'))) === '#1fb24c', 'active orb palette back to green');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'still connected after accent switch');
    await tab(1).click();
    await page.waitForSelector('.stats__cards');
    assert((await page.locator('.stats-card__title').first().innerText()).trim() === 'Скорость сейчас', 'speed card');
    await waitFor(async () => (await page.locator('.stat-pair').first().innerText()).includes('1,00 ГБ'), 'session traffic totals', 4000);
    assert((await page.locator('.stat-pair').first().innerText()).includes('50,0 МБ'), 'session upload total');
    await seg('Соединения').click();
    await waitFor(async () => (await page.locator('.conn-row').count()) === 2, 'two connections listed');
    const hosts = (await page.locator('.conn-row__host').allInnerTexts()).map((s) => s.trim());
    assert(hosts.join('|') === 'example.org|dns.example', `connection hosts: ${hosts.join('|')}`);
    const apiCall = await page.evaluate(() => window.__test.httpCalls.find((c) => c.kind === 'api'));
    assert(apiCall && /^Bearer [0-9a-f]{32}$/.test(apiCall.headers.Authorization), 'clash api bearer auth');
    await page.locator('.conn-row__close').first().click();
    await waitFor(async () => (await page.evaluate(() => window.__test.deletes.length)) === 1, 'delete request sent');
    const del1 = await page.evaluate(() => window.__test.deletes[0]);
    assert(/\/connections\/c1$/.test(del1.url) && /^Bearer /.test(del1.headers.Authorization), `delete one: ${JSON.stringify(del1)}`);
    await waitFor(async () => (await page.locator('.conn-row').count()) === 1, 'list refreshed after close', 5000);
    await page.locator('.inspector .btn--ghost').click();
    await waitFor(async () => (await page.evaluate(() => window.__test.deletes.length)) === 2, 'delete all sent');
    const del2 = await page.evaluate(() => window.__test.deletes[1]);
    assert(del2.url.endsWith('/connections'), `delete all url: ${del2.url}`);
    await waitFor(async () => (await page.locator('.conn-row').count()) === 0, 'no connections left', 5000);
    assert((await txt('.inspector .empty__title')) === 'Нет активных соединений', 'empty inspector state');
    // Inspector off → stats shows overview with footnote and no segmented switch.
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Подключение');
    await page.waitForSelector('.switch[aria-label="Инспектор трафика"]');
    await page.locator('.switch[aria-label="Инспектор трафика"]').click();
    await back();
    await page.waitForSelector('.settings__title');
    await tab(1).click();
    await page.waitForSelector('.stats__cards');
    assert((await page.locator('.stats__head .segmented').count()) === 0, 'inspector tab hidden when disabled');
    assert((await txt('.stats-footnote')).includes('Инспектор скрыт'), 'hidden inspector note');
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Подключение');
    await page.waitForSelector('.switch[aria-label="Инспектор трафика"]');
    await page.locator('.switch[aria-label="Инспектор трафика"]').click();
    await back();
    await page.waitForSelector('.settings__title');
    // changing routing while connected reloads the tunnel config (smart → all traffic → smart)
    const startsBefore = await page.evaluate(() => window.__test.vpnStarts.length);
    await openSection('Маршрутизация');
    await routingOption(1).click();
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === startsBefore + 1, 'vpnStart on routing change');
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'reconnected (all traffic)');
    const cfgAllLive = await page.evaluate(() => window.__test.vpnStarts[window.__test.vpnStarts.length - 1].config);
    assert(!cfgAllLive.route.rule_set && cfgAllLive.route.final === 'proxy', 'all-traffic config applied live (no rule sets, final proxy)');
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Маршрутизация');
    await routingOption(0).click();
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === startsBefore + 2, 'vpnStart on routing change back');
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'reconnected (smart)');
    const cfgSmartLive = await page.evaluate(() => window.__test.vpnStarts[window.__test.vpnStarts.length - 1].config);
    assert(Array.isArray(cfgSmartLive.route.rule_set) && cfgSmartLive.route.rule_set.length === 3, 'smart config restored with rule sets');
    assert(!cfgSmartLive.route.rules.some((x) => x.network === 'udp' && x.port === 443), 'smart config does not block QUIC/UDP');
    assert(cfgSmartLive.inbounds[0].mtu === 1500, 'android tun uses standard 1500 MTU');
    assert(cfgSmartLive.route.rules[0].ip_cidr && cfgSmartLive.route.rules[0].ip_cidr[0] === '::/0' && cfgSmartLive.route.rules[0].action === 'reject', 'android tunnel rejects IPv6 first (server is IPv4-only)');
    assert(cfgSmartLive.route.rules.findIndex((x) => x.action === 'sniff') === 1, 'IPv6 reject precedes sniff');
    assert(cfgSmartLive.dns.strategy === 'ipv4_only', 'android DNS resolves IPv4 only');
    // per-rule switches in rules mode reload the running tunnel config too
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Маршрутизация');
    await routingOption(2).click();
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === startsBefore + 3, 'vpnStart on switching to rules mode');
    await waitFor(async () => (await routingOption(2).getAttribute('aria-checked')) === 'true', 'rules mode checked');
    const cfgRulesLive = await page.evaluate(() => window.__test.vpnStarts[window.__test.vpnStarts.length - 1].config);
    assert(Array.isArray(cfgRulesLive.route.rule_set) && cfgRulesLive.route.rule_set.length === 3, 'rules config has 3 rule sets');
    assert(!cfgRulesLive.route.rules.some((x) => x.network === 'udp' && x.port === 443), 'rules config does not block QUIC/UDP');
    await page.locator('.row-tap').filter({ hasText: 'Активные правила' }).click();
    await page.waitForSelector('.push__title');
    await waitFor(async () => (await page.locator('.rule-row .switch').count()) === 3, 'three rule switches live');
    await page.locator('.rule-row').filter({ hasText: 'Реклама и трекеры' }).locator('.switch').click();
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === startsBefore + 4, 'vpnStart on rule toggle');
    const cfgNoAds = await page.evaluate(() => window.__test.vpnStarts[window.__test.vpnStarts.length - 1].config);
    assert(!cfgNoAds.route.rules.some((x) => Array.isArray(x.rule_set) && x.rule_set.includes('geosite-ads')), 'ads rule removed after toggle off');
    assert(cfgNoAds.route.rule_set.length === 2, 'rule sets shrink when ads is off');
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.rulesConfig))?.ads === false, 'rulesConfig.ads persisted false');
    await page.locator('.rule-row').filter({ hasText: 'Реклама и трекеры' }).locator('.switch').click();
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === startsBefore + 5, 'vpnStart on rule toggle back');
    await click('.push__back');
    await waitTitle('Маршрутизация');
    assert((await txt('.push__title')) === 'Маршрутизация', 'back from rules → routing section');
    await routingOption(0).click();
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === startsBefore + 6, 'vpnStart on switching back to smart');
    await waitFor(async () => (await routingOption(0).getAttribute('aria-checked')) === 'true', 'smart checked after live rules test');
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'reconnected (smart after rules test)');
    // auto-reconnect after a real network switch while connected (only once the tunnel settled)
    const startsNet = await page.evaluate(() => window.__test.vpnStarts.length);
    await sleep(800); // > networkCooldownMs
    await page.evaluate(() => window.__dizoFromNative('network', JSON.stringify({ online: true, changed: true })));
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === startsNet + 1, 'vpnStart on network change');
    // Regression: Android reports network changes when our own tun becomes the default network.
    // Those events during a reconnect and right after connect must NOT restart the VPN again.
    await page.evaluate(() => {
      for (let i = 0; i < 4; i++) window.__dizoFromNative('network', JSON.stringify({ online: true, changed: true }));
    });
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'reconnected after network change');
    await page.evaluate(() => {
      window.__dizoFromNative('network', JSON.stringify({ online: true, changed: true }));
      window.__dizoFromNative('network', JSON.stringify({ online: false, changed: true }));
      window.__dizoFromNative('network', JSON.stringify({ online: true, changed: true }));
    });
    await sleep(250);
    assert((await page.evaluate(() => window.__test.vpnStarts.length)) === startsNet + 1, 'no reconnect loop from tun network events');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'still connected after ignored network events');
    // Quick Settings tile path toggles the tunnel too
    await page.evaluate(() => window.__dizoTileToggle());
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключено', 'tile toggle disconnects');
    await page.evaluate(() => window.__dizoTileToggle());
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'tile toggle reconnects');
    await page.waitForSelector('.round-ctl');
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключено', 'disconnected');
  });

  await step('9. failover: unhealthy tunnel switches to the best remaining server and shows the notice', async () => {
    assert((await txt('.server-card__name')) === 'Берлин', 'starting on Berlin');
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'connected to Berlin');
    const before = await page.evaluate(() => window.__test.vpnStarts.length);
    await page.evaluate(() => { window.__test.healthFail = true; });
    await waitFor(async () => (await page.evaluate(() => window.__test.vpnStarts.length)) === before + 1, 'failover reconnects', 5000);
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'reconnected after failover', 3000);
    await page.evaluate(() => { window.__test.healthFail = false; });
    await waitFor(async () => (await txt('.server-card__name')) === 'Тест-Один', 'switched to best remaining (40 ms)');
    await waitFor(async () => (await page.locator('.notice__text').count()) === 1, 'failover notice on Home');
    const notice = await txt('.notice__text');
    assert(/^Авто-переключение: Берлин → Тест-Один в \d{2}:\d{2}$/.test(notice), `notice text: ${notice}`);
    const startsAfter = await page.evaluate(() => window.__test.vpnStarts.length);
    await sleep(700);
    assert((await page.evaluate(() => window.__test.vpnStarts.length)) === startsAfter, 'no extra reconnect while healthy');
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключено', 'disconnected');
  });

  await step('9b. offline event with a live tunnel recovers via probe/resume without restarting VPN', async () => {
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'connected before offline test');
    const starts = await page.evaluate(() => window.__test.vpnStarts.length);
    // Only the offline event arrives (the online notification is "lost" while WebView was frozen).
    await page.evaluate(() => window.__dizoFromNative('network', JSON.stringify({ online: false, changed: true })));
    await waitFor(async () => (await txt('.home__state-text')).includes('Нет сети'), 'waiting-network state shown');
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'probe recovered the connected state', 4000);
    assert((await page.evaluate(() => window.__test.vpnStarts.length)) === starts, 'probe recovery did not restart the VPN');
    // Returning to the app (onResume hook) recovers immediately even before the retry timer fires.
    await page.evaluate(() => {
      window.__dizoFromNative('network', JSON.stringify({ online: false, changed: true }));
      window.__dizoResume && window.__dizoResume();
    });
    await waitFor(async () => (await txt('.home__state-text')) === 'Подключено', 'resume hook recovered the connected state', 3000);
    assert((await page.evaluate(() => window.__test.vpnStarts.length)) === starts, 'resume recovery did not restart the VPN');
    await click('.round-ctl');
    await waitFor(async () => (await txt('.home__state-text')) === 'Отключено', 'disconnected after offline test');
  });

  await step('10. server context menu (Android ⋮): pin moves to "Закреплённые", hide/unhide group, delete manual server', async () => {
    await click('.server-card');
    await page.waitForSelector('.push__title');
    assert((await page.locator('.srv-row').count()) === 4, 'four rows');
    const row = (name) => page.locator('.srv-row').filter({ hasText: name });
    await row('Германия').locator('.srv-row__more').click();
    await page.waitForSelector('.menu');
    const items = (await page.locator('.menu .menu__item').allInnerTexts()).map((s) => s.trim());
    assert(items.includes('Замерить пинг') && items.includes('Закрепить') && items.includes('Скрыть') && items.includes('Удалить'), `menu items: ${items.join('|')}`);
    await page.locator('.menu .menu__item').filter({ hasText: 'Закрепить' }).click();
    await waitFor(async () => (await page.locator('.srv-section__title').first().textContent()).trim() === 'Закреплённые', 'pinned section');
    assert((await page.locator('.srv-row__name').first().innerText()).trim() === 'Германия', 'pinned server sorted first');
    assert((await page.locator('.srv-row__pin').count()) === 1, 'pin marker shown');
    await row('Германия').locator('.srv-row__more').click();
    await page.waitForSelector('.menu');
    await page.locator('.menu .menu__item').filter({ hasText: 'Скрыть' }).click();
    await waitFor(async () => (await page.locator('.srv-row').count()) === 3, 'hidden server removed from list');
    assert((await txt('.srv-hidden-toggle')).includes('Скрытые · 1'), 'hidden group toggle');
    await click('.srv-hidden-toggle');
    await waitFor(async () => (await page.locator('.srv-row--dim').count()) === 1, 'hidden row revealed');
    await page.locator('.srv-row--dim .srv-row__more').click();
    await page.waitForSelector('.menu');
    await page.locator('.menu .menu__item').filter({ hasText: 'Показать' }).click();
    await waitFor(async () => (await page.locator('.srv-hidden-toggle').count()) === 0, 'hidden group gone after unhide');
    assert((await page.locator('.srv-row').count()) === 4, 'all four rows visible again');
    await row('Германия').locator('.srv-row__more').click();
    await page.waitForSelector('.menu');
    await page.locator('.menu .menu__item[data-danger]').click();
    await page.waitForSelector('.dialog');
    assert((await txt('.dialog__msg')) === 'Удалить сервер «Германия»?', 'delete confirm text');
    await page.locator('.dialog .btn--danger').click();
    await waitFor(async () => (await page.locator('.srv-row').count()) === 3, 'manual server removed');
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).servers.length);
    assert(stored === 3, `stored servers after delete: ${stored}`);
  });

  await step('11. export to clipboard → edit → import; light theme + thumb layout + data survive reload', async () => {
    await click('.push__back');
    await page.waitForSelector('.round-ctl');
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Данные и диагностика');
    await page.locator('.row-tap').filter({ hasText: 'Экспорт настроек и серверов' }).click();
    await waitFor(async () => (await page.locator('.toast').filter({ hasText: 'Резервная копия сохранена' }).count()) === 1, 'export toast');
    const exportedRaw = await page.evaluate(() => window.__test.clipboard);
    const exported = JSON.parse(exportedRaw);
    assert(exported.app === 'dizo' && exported.servers.length === 3 && exported.subscriptions.length === 1, 'exported backup shape');
    assert(exported.settings.lastServerId === exported.servers[0].id, 'exported selection');
    const backup = exported;
    const keep = backup.servers.filter((s) => s.name.includes('Берлин') || s.name.includes('Нидерланды'));
    assert(keep.length === 2, 'two servers kept in edited backup');
    backup.servers = keep;
    backup.settings.theme = 'light';
    backup.settings.buttonPlacement = 'thumb';
    backup.settings.lastServerId = keep.find((s) => s.name.includes('Берлин')).id;
    await page.evaluate((json) => { window.__test.clipboard = json; }, JSON.stringify(backup));
    await page.locator('.row-tap').filter({ hasText: 'Импорт из резервной копии' }).click();
    await waitFor(async () => (await page.locator('.toast').filter({ hasText: 'Данные импортированы' }).count()) === 1, 'import toast');
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'imported theme applied');
    await back();
    await page.waitForSelector('.settings__title');
    await tab(0).click();
    await page.waitForSelector('.home--thumb .capsule-ctl');
    assert((await txt('.server-card__name')) === 'Берлин', 'imported selection');
    assert((await txt('.capsule-ctl')).includes('Подключить'), 'capsule label');
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')));
    assert(stored.servers.length === 2 && stored.subscriptions.length === 1, 'imported data persisted');
    await page.reload();
    await page.waitForSelector('.home--thumb .capsule-ctl');
    assert((await txt('.server-card__name')) === 'Берлин', 'selection persisted across reload');
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'theme persisted across reload');
    const stored2 = await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')));
    assert(stored2.servers.length === 2 && stored2.settings.buttonPlacement === 'thumb', 'data persisted across reload');
  });

  await step('12. back button: closes sheet, pops pushed screen, returns to Home tab, then exits', async () => {
    await click('.server-card');
    await page.waitForSelector('.push__title');
    await click('.push__actions .icon-btn');
    await page.waitForSelector('.sheet');
    await page.evaluate(() => window.__dizoBack());
    await waitFor(async () => (await page.locator('.sheet').count()) === 0, 'sheet closed by back');
    assert((await txt('.push__title')) === 'Серверы', 'still on Servers');
    await page.evaluate(() => window.__dizoBack());
    await waitFor(async () => (await page.locator('.home--thumb').count()) === 1, 'back pops to Home');
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await page.evaluate(() => window.__dizoBack());
    await waitFor(async () => (await page.locator('.home').count()) === 1, 'back from settings → home');
    assert((await page.evaluate(() => !!window.__test.exited)) === false, 'not exited yet');
    await page.evaluate(() => window.__dizoBack());
    await waitFor(async () => (await page.evaluate(() => !!window.__test.exited)) === true, 'exitApp called');
  });

  await step('13. reset settings: confirm dialog, defaults restored, servers kept, theme/placement back to defaults', async () => {
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Данные и диагностика');
    await page.locator('.row-tap').filter({ hasText: 'Сбросить настройки' }).click();
    await page.waitForSelector('.dialog');
    assert((await txt('.dialog__msg')) === 'Сбросить все настройки к значениям по умолчанию?', 'reset confirm text');
    const okBtn = page.locator('.dialog .btn--danger');
    assert((await okBtn.innerText()).trim() === 'Сбросить', 'reset confirm label');
    await okBtn.click();
    await waitFor(async () => (await page.locator('.toast').filter({ hasText: 'Настройки сброшены' }).count()) === 1, 'reset toast');
    await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'theme reset to dark');
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')));
    const s = stored.settings;
    assert(s.theme === 'dark' && s.buttonPlacement === 'top' && s.language === 'system', `look settings reset: ${JSON.stringify(s)}`);
    assert(s.failover === true && s.showInspector === true && s.greenAccent === true && s.accentColor === 'green', 'switches and accent reset');
    assert(s.killSwitch === false && s.autoReconnect === true, 'new switches reset');
    assert(s.connectionMode === 'tun' && s.autoStart === false && s.closeToTray === false, 'platform settings forced');
    assert(stored.servers.length === 2 && stored.servers.some((x) => x.name.includes('Берлин')), 'servers kept after reset');
    await back();
    await page.waitForSelector('.settings__title');
    assert((await page.locator('.settings .row-tap').count()) === 5 && !(await txt('.settings')).includes('Приложение'), 'root still has no desktop-only sections after reset');
    assert((await page.evaluate(() => document.documentElement.dataset.accent)) === 'green', 'accent reset to green');
    await tab(0).click();
    await page.waitForSelector('.home .round-ctl');
    assert((await txt('.server-card__name')) === 'Берлин', 'selection kept after reset');
  });

  await step('14. delete subscription via Android ⋮ on sub header, then delete last manual server → empty Home', async () => {
    await click('.server-card');
    await page.waitForSelector('.push__title');
    assert((await page.locator('.srv-row').count()) === 2, 'two rows');
    await page.locator('.sub-head__meta .icon-btn[aria-label="Ещё"]').click();
    await page.waitForSelector('.menu');
    await page.locator('.menu .menu__item').filter({ hasText: 'Удалить подписку' }).click();
    await page.waitForSelector('.dialog');
    assert((await txt('.dialog__msg')) === 'Удалить подписку «Моя подписка» и все её серверы?', 'delete sub confirm');
    await page.locator('.dialog .btn--danger').click();
    await waitFor(async () => (await page.locator('.srv-row').count()) === 1, 'subscription servers removed');
    assert((await txt('.srv-row__name')) === 'Нидерланды', 'manual server remains');
    await page.locator('.srv-row__more').click();
    await page.waitForSelector('.menu');
    await page.locator('.menu .menu__item[data-danger]').click();
    await page.waitForSelector('.dialog');
    assert((await txt('.dialog__msg')) === 'Удалить сервер «Нидерланды»?', 'delete last server confirm');
    await page.locator('.dialog .btn--danger').click();
    await waitFor(async () => (await page.locator('.push .empty__title').count()) === 1, 'empty servers screen');
    assert((await txt('.push .empty__title')) === 'Пока нет серверов', 'servers empty title');
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')));
    assert(stored.servers.length === 0 && stored.subscriptions.length === 0, 'all data cleared');
    await click('.push__back');
    await page.waitForSelector('.home__inner--empty');
    assert((await txt('.empty__title')) === 'Нет серверов', 'empty Home');
  });

  await step('15. Android app picker (name + icon, direct/block) and auto update installer handoff', async () => {
    await tab(2).click();
    await page.waitForSelector('.settings__title');
    await openSection('Маршрутизация');
    await page.locator('.row-tap').filter({ hasText: 'Приложения' }).first().click();
    await waitTitle('Приложения');
    const targets = (await page.locator('.app-add .segmented__item').allInnerTexts()).map((s) => s.trim());
    assert(targets.join('|') === 'Напрямую|Блок', 'phone app targets are direct/block: ' + targets.join('|'));
    assert((await page.locator('.app-add input').count()) === 0, 'no manual process input on phone');
    await page.locator('.app-add .btn').filter({ hasText: 'Выбрать приложение' }).click();
    await page.waitForSelector('.sheet .app-choice');
    const labels = (await page.locator('.sheet .app-choice__label').allInnerTexts()).map((s) => s.trim());
    assert(labels.join('|') === 'Telegram|Мой Банк', 'installed app labels (not package names): ' + labels.join('|'));
    assert(!(await page.locator('.sheet').innerText()).includes('org.telegram.messenger'), 'package name not shown in picker');
    const iconTags = await page.locator('.sheet .app-choice').evaluateAll((els) => els.map((e) => (e.querySelector('img.app-icon') ? 'img' : 'fallback')));
    assert(iconTags.includes('img') && iconTags.includes('fallback'), 'picker shows app icons with fallback: ' + iconTags.join(','));
    await page.locator('.sheet .app-choice').filter({ hasText: 'Telegram' }).click();
    await waitFor(async () => (await page.locator('.sheet').count()) === 0, 'picker closed');
    await waitFor(async () => (await page.locator('.rule-row').count()) === 1, 'app rule row added');
    const rowText = (await page.locator('.rule-row').first().innerText()).trim();
    assert(rowText.includes('Telegram') && !rowText.includes('org.telegram.messenger'), 'rule row shows app label: ' + rowText);
    assert((await page.locator('.rule-row img.app-icon').count()) === 1, 'rule row shows app icon');
    const stored1 = await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.appRules);
    assert(stored1.length === 1 && stored1[0].process === 'org.telegram.messenger' && stored1[0].label === 'Telegram' && stored1[0].target === 'direct', 'app rule stored as package + direct: ' + JSON.stringify(stored1));
    assert(typeof stored1[0].icon === 'string' && stored1[0].icon.startsWith('data:image/png;base64,'), 'app icon stored with rule');
    await page.locator('.rule-row .rule-target').click();
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.appRules[0].target)) === 'block', 'target cycles to block');
    await page.locator('.rule-row .rule-target').click();
    await waitFor(async () => (await page.evaluate(() => JSON.parse(localStorage.getItem('dizo.android.v1')).settings.appRules[0].target)) === 'direct', 'target cycles back to direct');
    await click('.push__back');
    await waitTitle('Маршрутизация');
    await back();
    await page.waitForSelector('.settings__title');
    await page.locator('.settings .row-tap').filter({ hasText: 'О программе' }).first().click();
    await waitTitle('О программе');
    await page.locator('.row-tap').filter({ hasText: 'Проверить обновления' }).click();
    await waitFor(async () => (await page.evaluate(() => window.__test.updateInstalls.length)) === 1, 'native update installer triggered');
    const updUrl = await page.evaluate(() => window.__test.updateInstalls[0]);
    assert(updUrl === 'https://github.com/doctorBax/dizo/releases/download/v9.9.9/Dizo-android-9.9.9.apk', 'update APK URL handed to native: ' + updUrl);
    await waitFor(async () => (await page.locator('.toast').filter({ hasText: 'Скачиваем обновление' }).count()) === 1, 'downloading toast shown');
    await back();
    await page.waitForSelector('.settings__title');
  });

  assert(pageErrors.length === 0, `page errors: ${pageErrors.join(' || ')}`);
  console.log(`\nANDROID WEB MOCK: ${results.length}/${results.length} steps passed`);
} catch (e) {
  console.error(`\nFAILED at "${current}": ${e.stack || e}`);
  if (pageErrors.length) console.error('page errors:', pageErrors);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  server.close();
}
