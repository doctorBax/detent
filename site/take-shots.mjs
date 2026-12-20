// Captures real Dizo UI screenshots for the website from the Vite mock bridge.
// Usage: npm run dev:web  (in another terminal), then `node site/take-shots.mjs`
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.SHOT_BASE || 'http://localhost:5199/';
const OUT = path.resolve('site/assets/shots');
mkdirSync(OUT, { recursive: true });
const CHROME = [
  process.env.CHROME_PATH,
  'C:\\Users\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean).find((p) => existsSync(p));
if (!CHROME) { console.error('Chrome not found'); process.exit(1); }

const PHONE = { width: 380, height: 740 };
const DESKTOP = { width: 1180, height: 760 };
const shots = [
  ['home-connected', 'mock=1&phase=connected&theme=dark', PHONE],
  ['home-capsule', 'mock=1&phase=connected&placement=thumb&theme=dark', PHONE],
  ['servers', 'mock=1&phase=connected&screen=servers&theme=dark', PHONE],
  ['stats', 'mock=1&phase=connected&screen=stats&theme=dark', PHONE],
  ['settings', 'mock=1&phase=connected&screen=settings&theme=dark', PHONE],
  ['add-server', 'mock=1&phase=connected&screen=add&addTab=sub&theme=dark', PHONE],
  ['desktop-home', 'mock=1&phase=connected&theme=dark', DESKTOP],
  ['desktop-stats', 'mock=1&phase=connected&screen=stats&theme=dark', DESKTOP],
  ['en-home', 'mock=1&phase=connected&theme=dark&lang=en', PHONE],
  ['en-home-capsule', 'mock=1&phase=connected&placement=thumb&theme=dark&lang=en', PHONE],
  ['en-servers', 'mock=1&phase=connected&screen=servers&theme=dark&lang=en', PHONE],
  ['en-stats', 'mock=1&phase=connected&screen=stats&theme=dark&lang=en', PHONE],
  ['en-settings', 'mock=1&phase=connected&screen=settings&theme=dark&lang=en', PHONE],
  ['en-add-server', 'mock=1&phase=connected&screen=add&addTab=sub&theme=dark&lang=en', PHONE],
  ['en-desktop-home', 'mock=1&phase=connected&theme=dark&lang=en', DESKTOP],
  ['en-desktop-stats', 'mock=1&phase=connected&screen=stats&theme=dark&lang=en', DESKTOP],
];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const errors = [];
for (const [name, query, size] of shots) {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  await page.goto(`${BASE}?${query}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app', { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  console.log('shot', name, size.width + 'x' + size.height);
  await page.close();
}
if (errors.length) console.log('PAGE ERRORS:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
