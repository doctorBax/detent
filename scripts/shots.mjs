// Screenshot helper for design iteration against the Vite dev server (mock bridge).
// Usage: node scripts/shots.mjs [name ...]   (defaults to all in SHOTS)
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.SHOT_BASE || 'http://localhost:5199/';
const OUT = path.resolve('tests/e2e/out');
mkdirSync(OUT, { recursive: true });

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Users\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const W = 380;
const H = 740;

const SHOTS = {
  home_dark_disconnected: 'mock=1&phase=disconnected&theme=dark',
  home_dark_connected: 'mock=1&phase=connected&theme=dark',
  home_dark_thumb: 'mock=1&phase=connected&placement=thumb&theme=dark',
  home_dark_thumb_auto: 'mock=1&phase=auto-switched&placement=thumb&theme=dark',
  home_dark_auto_switch: 'mock=1&phase=auto-switched&theme=dark',
  home_dark_switching: 'mock=1&phase=switching&theme=dark',
  home_dark_offline: 'mock=1&phase=waiting-network&placement=thumb&theme=dark',
  home_dark_degraded: 'mock=1&phase=degraded&theme=dark',
  home_dark_failed: 'mock=1&phase=failed&theme=dark',
  home_light_connected: 'mock=1&phase=connected&theme=light',
  home_green_connected: 'mock=1&phase=connected&theme=dark&green=1',
  home_light_thumb_green: 'mock=1&phase=connected&placement=thumb&theme=light&green=1',
  home_connecting: 'mock=1&phase=connecting&theme=dark',
  servers_dark: 'mock=1&phase=connected&screen=servers&theme=dark',
  servers_light: 'mock=1&phase=connected&screen=servers&theme=light',
  add_sub: 'mock=1&phase=connected&screen=add&addTab=sub&theme=dark',
  add_links: 'mock=1&phase=connected&screen=add&addTab=links&theme=dark',
  stats_overview: 'mock=1&phase=connected&screen=stats&theme=dark',
  stats_connections: 'mock=1&phase=connected&screen=stats&statsTab=connections&theme=dark',
  stats_overview_light: 'mock=1&phase=connected&screen=stats&theme=light',
  settings_dark: 'mock=1&phase=connected&screen=settings&theme=dark',
  settings_light: 'mock=1&phase=connected&screen=settings&theme=light',
  rules_dark: 'mock=1&phase=connected&screen=rules&theme=dark',
  logs_dark: 'mock=1&phase=connected&screen=logs&theme=dark',
  en_home: 'mock=1&phase=connected&theme=dark&lang=en',
  en_servers: 'mock=1&phase=connected&screen=servers&theme=dark&lang=en',
  en_settings: 'mock=1&phase=connected&screen=settings&theme=dark&lang=en',
  en_stats: 'mock=1&phase=connected&screen=stats&theme=dark&lang=en',
};

const names = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const todo = names.length ? names : Object.keys(SHOTS);

const exe = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!exe) {
  console.error('No Chrome found');
  process.exit(1);
}

const browser = await chromium.launch({ executablePath: exe, headless: true });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

for (const name of todo) {
  const q = SHOTS[name];
  if (!q) {
    console.log('skip unknown', name);
    continue;
  }
  await page.goto(`${BASE}?${q}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(450);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  console.log('shot', name, '->', file);
}
if (errors.length) {
  console.log('PAGE ERRORS:\n' + errors.slice(0, 20).join('\n'));
}
await browser.close();
