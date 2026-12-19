// Generates app + tray icons (PNG/ICO) from inline SVG using the installed Chrome via Playwright.
// Output: resources/icons/{icon.ico, icon.png, 256x256.png, tray-light.*, tray-dark.*}
//         android/app/res/mipmap-*/ic_launcher[_round].png, drawable-xxxhdpi/ic_launcher_foreground.png
//
// Design — the Detent logo: a pure black tile with a green hollow (outline) triangle pointing up
// (base horizontal at the bottom, apex in the middle of the top edge). Tray icons use the same
// outlined triangle (live green on dark taskbars, darker green on light ones).
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const CHROME = [
  process.env.CHROME_PATH,
  'C:\\Users\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean).find((p) => existsSync(p));
if (!CHROME) {
  console.error('Chrome not found');
  process.exit(1);
}

const OUT = path.resolve('resources/icons');
const ANDROID_RES = path.resolve('android/app/res');
mkdirSync(OUT, { recursive: true });

const GREEN = '#30d158';
const GREEN_DARK = '#1f8a3e';

/** Hollow triangle between three points. */
function triangle({ a, b, c, stroke, color }) {
  return `<path d="M ${a[0]} ${a[1]} L ${b[0]} ${b[1]} L ${c[0]} ${c[1]} Z" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>`;
}

// Full-bleed rounded tile (Windows / legacy launcher icon).
const APP_SVG = () => `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="116" fill="#000000"/>
  ${triangle({ a: [256, 140], b: [376, 356], c: [136, 356], stroke: 44, color: GREEN })}
</svg>`;

// Adaptive foreground layer (108dp canvas, motif inside the 66dp safe zone; background is black).
const ANDROID_FG_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  ${triangle({ a: [256, 184], b: [328, 312], c: [184, 312], stroke: 30, color: GREEN })}
</svg>`;

const traySvg = (color) => `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  ${triangle({ a: [256, 142], b: [392, 384], c: [120, 384], stroke: 60, color })}
</svg>`;

/** Pack PNG buffers into an ICO container (PNG-compressed entries, supported since Vista). */
function buildIco(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6 + count * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  let offset = header.length;
  const blobs = [];
  entries.forEach((e, i) => {
    const base = 6 + i * 16;
    header.writeUInt8(e.size >= 256 ? 0 : e.size, base);
    header.writeUInt8(e.size >= 256 ? 0 : e.size, base + 1);
    header.writeUInt8(0, base + 2);
    header.writeUInt8(0, base + 3);
    header.writeUInt16LE(1, base + 4);
    header.writeUInt16LE(32, base + 6);
    header.writeUInt32LE(e.png.length, base + 8);
    header.writeUInt32LE(offset, base + 12);
    offset += e.png.length;
    blobs.push(e.png);
  });
  return Buffer.concat([header, ...blobs]);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });

async function render(svg, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  const html = `<html><body style="margin:0;background:transparent">${svg.replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body></html>`;
  await page.setContent(html);
  await page.waitForTimeout(60);
  const buf = await page.screenshot({ omitBackground: true, type: 'png', clip: { x: 0, y: 0, width: size, height: size } });
  await page.close();
  return buf;
}

// ---- App icon (ico + png) ----
const appSizes = [16, 24, 32, 48, 64, 128, 256];
const appEntries = [];
for (const s of appSizes) appEntries.push({ size: s, png: await render(APP_SVG(), s) });
writeFileSync(path.join(OUT, 'icon.ico'), buildIco(appEntries));
writeFileSync(path.join(OUT, 'icon.png'), await render(APP_SVG(), 512));
writeFileSync(path.join(OUT, '256x256.png'), appEntries.find((e) => e.size === 256).png);

// ---- Tray icons (light = bright green triangle for dark taskbar; dark = darker green for light taskbar) ----
const traySizes = [16, 20, 24, 32, 40, 48];
for (const [name, color] of [
  ['tray-light', GREEN],
  ['tray-dark', GREEN_DARK],
]) {
  const entries = [];
  for (const s of traySizes) entries.push({ size: s, png: await render(traySvg(color), s) });
  writeFileSync(path.join(OUT, `${name}.ico`), buildIco(entries));
  writeFileSync(path.join(OUT, `${name}.png`), entries.find((e) => e.size === 32).png);
}

// ---- Android launcher icons ----
if (existsSync(path.dirname(ANDROID_RES))) {
  const densities = [
    ['mdpi', 48],
    ['hdpi', 72],
    ['xhdpi', 96],
    ['xxhdpi', 144],
    ['xxxhdpi', 192],
  ];
  for (const [dpi, size] of densities) {
    const dir = path.join(ANDROID_RES, `mipmap-${dpi}`);
    mkdirSync(dir, { recursive: true });
    const png = await render(APP_SVG(), size);
    writeFileSync(path.join(dir, 'ic_launcher.png'), png);
    // Pre-API-26 devices have no adaptive icons; roundIcon must also resolve there.
    writeFileSync(path.join(dir, 'ic_launcher_round.png'), png);
  }
  // 432 px at xxxhdpi = 108 dp (the adaptive-icon foreground layer size).
  const fgDir = path.join(ANDROID_RES, 'drawable-xxxhdpi');
  mkdirSync(fgDir, { recursive: true });
  writeFileSync(path.join(fgDir, 'ic_launcher_foreground.png'), await render(ANDROID_FG_SVG, 432));
  console.log('android icons written to', ANDROID_RES);
}

await browser.close();
console.log('icons written to', OUT);
