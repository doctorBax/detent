// Captures real Dizo UI screenshots (dark + light, RU + EN) from the Vite mock bridge and frames
// phone screens in the MIT "screenflow" iPhone frame downloaded from
// https://github.com/marvinhuelsmann/screenflow (same 2622×1206 screen as iPhone 18 Pro).
// Usage: npm run dev:web  (in another terminal), then `node site/take-shots.mjs`
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.SHOT_BASE || 'http://localhost:5199/';
const OUT = path.join(HERE, 'assets', 'shots');
const RAW = path.join(HERE, '.raw-shots');
const FRAME_SVG = readFileSync(path.join(HERE, 'assets', 'frames', 'iphone-frame-silver.svg'), 'utf8');
mkdirSync(OUT, { recursive: true });

const CHROME = [
  process.env.CHROME_PATH,
  'C:\\Users\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean).find((p) => existsSync(p));
if (!CHROME) { console.error('Chrome not found'); process.exit(1); }

// iPhone 18 Pro logical 402×874 pt @3x = 2622×1206 px. App mock renders at 402×874 with DPR 3 and
// safe-area padding (62 pt top for Dynamic Island, 34 pt bottom for the home indicator).
const IPHONE18_PRO = { width: 402, height: 874, deviceScaleFactor: 3 };
// Electron opens 1120×760 with webContents zoom 1.2 → 933×633 CSS px; 2.4× DPR yields 2240×1520.
const DESKTOP = { width: 933, height: 633, deviceScaleFactor: 2.4 };
const PHONE_PAGES = [
  ['home', 'phase=connected'],
  ['home-capsule', 'phase=connected&placement=thumb'],
  ['servers', 'phase=connected&screen=servers'],
  ['stats', 'phase=connected&screen=stats'],
  ['settings', 'phase=connected&screen=settings'],
  ['add-server', 'phase=connected&screen=add&addTab=sub'],
];
const DESKTOP_PAGES = [
  ['desktop-home', 'phase=connected'],
  ['desktop-stats', 'phase=connected&screen=stats'],
];

// screenflow iPhone 17 Pro (identical 6.3" 2622×1206 screen geometry to iPhone 18 Pro) frame spec.
const SCREEN = { x: 38, y: 42, w: 804, h: 1748 };
const FRAME_OUT = { w: 1320, h: 2748 }; // 1.5× → screen region is exactly 1206×2622
const maskMatch = FRAME_SVG.match(/<path[^>]+id="Screen mask"[^>]+d="([^"]+)"/);
if (!maskMatch) throw new Error('screenflow frame: Screen mask path not found');
const maskParts = maskMatch[1].split('Z').filter((p) => p.trim()).map((p) => p.trim() + 'Z');
const phoneBody = maskParts[1];
const cutouts = maskParts.slice(2);
if (!phoneBody) throw new Error('screenflow frame: unexpected mask');

function composeFrame(screenshotPngBase64) {
  const defs = `<defs><clipPath id="sf-screen-clip"><path d="${phoneBody}"/></clipPath></defs>`;
  const image = `<image clip-path="url(#sf-screen-clip)" x="${SCREEN.x}" y="${SCREEN.y}" width="${SCREEN.w}" height="${SCREEN.h}" href="data:image/png;base64,${screenshotPngBase64}"/>`;
  const covers = cutouts
    .map((d) => `<path d="${d}" fill="black" stroke="black" stroke-width="16" stroke-linejoin="round" stroke-linecap="round"/>`)
    .join('');
  return FRAME_SVG
    .replace(/<svg width="880" height="1832"/, `<svg width="${FRAME_OUT.w}" height="${FRAME_OUT.h}"`)
    .replace('<g id="Phone">', `<g id="Phone">${defs}${image}${covers}`);
}

async function pngToWebp(webpPage, pngBuffer, quality = 0.9, outWidth = 0) {
  const b64 = await webpPage.evaluate(
    async ({ data, q, w }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const c = document.createElement('canvas');
      const scale = w && w < img.naturalWidth ? w / img.naturalWidth : 1;
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/webp', q).split(',')[1];
    },
    { data: pngBuffer.toString('base64'), q: quality, w: outWidth }
  );
  return Buffer.from(b64, 'base64');
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const compositor = await browser.newPage({ viewport: { width: FRAME_OUT.w, height: FRAME_OUT.h }, deviceScaleFactor: 1 });
const errors = [];
const jobs = [];
for (const [langKey, langQuery] of [['', ''], ['en-', '&lang=en']]) {
  for (const theme of ['dark', 'light']) {
    for (const [name, query] of PHONE_PAGES) jobs.push({ kind: 'phone', base: `${langKey}${name}-${theme}`, query: `${query}&theme=${theme}${langQuery}` });
    for (const [name, query] of DESKTOP_PAGES) jobs.push({ kind: 'desktop', base: `${langKey}${name}-${theme}`, query: `${query}&theme=${theme}${langQuery}` });
  }
}

// iPhone safe area: 62 pt top clears the Dynamic Island, 34 pt bottom clears the home indicator.
const SAFE_AREA_CSS = 'html{background:var(--bg)}body{padding-top:62px;padding-bottom:34px;box-sizing:border-box}.titlebar__brand{display:none!important}';

rmSync(RAW, { recursive: true, force: true });
mkdirSync(RAW, { recursive: true });

for (const job of jobs) {
  const vp = job.kind === 'phone' ? IPHONE18_PRO : DESKTOP;
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.deviceScaleFactor });
  page.on('pageerror', (e) => errors.push(`${job.base}: ${e}`));
  await page.goto(`${BASE}?mock=1&${job.query}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app', { timeout: 8000 }).catch(() => {});
  if (job.kind === 'phone') await page.addStyleTag({ content: SAFE_AREA_CSS });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
  const png = await page.screenshot();
  await page.close();

  if (job.kind === 'phone') {
    writeFileSync(path.join(RAW, `${job.base}.png`), png);
    const svg = composeFrame(png.toString('base64'));
    await compositor.setContent(`<!doctype html><style>html,body{margin:0;padding:0;background:transparent}svg{display:block}</style>${svg}`);
    await compositor.waitForTimeout(120);
    const framed = await compositor.screenshot({ omitBackground: true, type: 'png' });
    const full = await pngToWebp(compositor, framed, 0.9, 1320);
    const small = await pngToWebp(compositor, framed, 0.9, 660);
    writeFileSync(path.join(OUT, `${job.base}-1320.webp`), full);
    writeFileSync(path.join(OUT, `${job.base}-660.webp`), small);
    console.log('phone ', job.base, `${Math.round(full.length / 1024)} / ${Math.round(small.length / 1024)} KB (1206×2622 in 1320×2748 frame + 660w)`);
  } else {
    const full = await pngToWebp(compositor, png, 0.9, 2240);
    const small = await pngToWebp(compositor, png, 0.9, 1120);
    writeFileSync(path.join(OUT, `${job.base}-2240.webp`), full);
    writeFileSync(path.join(OUT, `${job.base}-1120.webp`), small);
    console.log('desk  ', job.base, `${Math.round(full.length / 1024)} / ${Math.round(small.length / 1024)} KB`);
  }
}
if (errors.length) console.log('PAGE ERRORS:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
