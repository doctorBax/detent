// Generates app + tray icons (PNG/ICO) from a vector SVG using the installed Chrome via Playwright.
// Output: resources/icons/{icon.ico, icon.png, 256x256.png, tray-light.*, tray-dark.*}
//         public/favicon.png
//         android/app/res/mipmap-*/ic_launcher[_round].png, drawable-xxxhdpi/ic_launcher_foreground.png
//
// Design — the Detent orb: a glossy green glass sphere on a pure black field.
// Desktop icons use a black rounded tile (transparent corners); Android's adaptive foreground
// carries the orb alone (black background colour), slightly larger than the desktop proportion.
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

// ---------- Palettes ----------

const PALETTES = {
  green: {
    body: [
      ['0%', '#0a7a2f'],
      ['32%', '#046a27'],
      ['64%', '#035a22'],
      ['86%', '#03471b'],
      ['100%', '#01290f'],
    ],
    sheen: [
      ['0%', '#f2faf1', 1],
      ['10%', '#e4f3e4', 1],
      ['20%', '#d0e9d2', 1],
      ['32%', '#aed8b3', 1],
      ['45%', '#82c08c', 1],
      ['58%', '#559f67', 1],
      ['72%', '#2d7d48', 1],
      ['86%', '#0f612f', 1],
      ['100%', '#075023', 0],
    ],
    glint: [
      ['0%', '#fbfefb', 1],
      ['20%', '#eef9ef', 1],
      ['45%', '#d6eed9', 1],
      ['70%', '#b8e1bf', 0.8],
      ['100%', '#9bd2a5', 0],
    ],
    bounce: [
      ['0%', '#2c7d49', 0],
      ['30%', '#358854', 0.25],
      ['60%', '#3f9460', 0.6],
      ['85%', '#4a9e6a', 0.92],
      ['100%', '#3c8a5c', 0.5],
    ],
    vignette: [
      ['0%', '#001a0a', 0],
      ['68%', '#001a0a', 0],
      ['86%', '#00180a', 0.34],
      ['96%', '#00150a', 0.72],
      ['100%', '#001208', 0.9],
    ],
    seam: '#023d18',
    rim: '#0a4020',
  },
  // Bright green for dark Windows taskbars (tray icon, no tile).
  trayLight: {
    body: [
      ['0%', '#7bea96'],
      ['32%', '#44d86c'],
      ['64%', '#2cc356'],
      ['86%', '#1ca844'],
      ['100%', '#0e7a30'],
    ],
    sheen: [
      ['0%', '#ffffff', 1],
      ['12%', '#f2fff5', 1],
      ['28%', '#d9fbe1', 1],
      ['45%', '#b5f2c4', 1],
      ['62%', '#8be2a3', 1],
      ['78%', '#5fd080', 1],
      ['100%', '#39b85f', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['25%', '#f4fff7', 1],
      ['55%', '#dcfbe4', 0.85],
      ['100%', '#c2f4d0', 0],
    ],
    bounce: [
      ['0%', '#3fae60', 0],
      ['40%', '#58c078', 0.3],
      ['75%', '#7ad697', 0.75],
      ['100%', '#96e4ae', 0.55],
    ],
    vignette: [
      ['0%', '#00300f', 0],
      ['68%', '#00300f', 0],
      ['88%', '#00280d', 0.3],
      ['100%', '#001e09', 0.78],
    ],
    seam: '#0b5a24',
    rim: '#0c6a2c',
  },
  // Deeper green for light Windows taskbars.
  trayDark: {
    body: [
      ['0%', '#3fb45c'],
      ['32%', '#259a45'],
      ['64%', '#1b883b'],
      ['86%', '#147330'],
      ['100%', '#0a5421'],
    ],
    sheen: [
      ['0%', '#f4fff6', 1],
      ['14%', '#e2f8e7', 1],
      ['32%', '#c4eecd', 1],
      ['50%', '#9ee0af', 1],
      ['68%', '#72cd8a', 1],
      ['84%', '#44b25f', 1],
      ['100%', '#229443', 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['30%', '#eefbf1', 1],
      ['60%', '#cdeed5', 0.8],
      ['100%', '#aee2bb', 0],
    ],
    bounce: [
      ['0%', '#2b8f47', 0],
      ['40%', '#3aa055', 0.3],
      ['75%', '#4fb56a', 0.72],
      ['100%', '#62c27a', 0.5],
    ],
    vignette: [
      ['0%', '#001d09', 0],
      ['68%', '#001d09', 0],
      ['88%', '#001a08', 0.34],
      ['100%', '#001507', 0.82],
    ],
    seam: '#064519',
    rim: '#0a5220',
  },
};

const stops = (list) => list.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('');

/**
 * Glossy orb in a 1024×1024 viewBox.
 * `r` is the orb radius; `tile` paints the black rounded-square plate behind it.
 */
function orbSvg({ r = 348, tile = true, palette = PALETTES.green } = {}) {
  const k = r / 348;
  const f = (n) => Math.round(n * 100) / 100;
  return `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="100%" height="100%">
  <defs>
    <radialGradient id="body" cx="50%" cy="58%" r="58%">
      ${stops(palette.body)}
    </radialGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      ${stops(palette.sheen)}
    </linearGradient>
    <linearGradient id="glint" x1="0" y1="0" x2="0" y2="1">
      ${stops(palette.glint)}
    </linearGradient>
    <linearGradient id="bounce" x1="0" y1="0" x2="0" y2="1">
      ${stops(palette.bounce)}
    </linearGradient>
    <radialGradient id="vignette" cx="50%" cy="50%" r="50%">
      ${stops(palette.vignette)}
    </radialGradient>
    <clipPath id="sphereClip">
      <circle cx="512" cy="512" r="${r}"/>
    </clipPath>
    <filter id="blurSoft" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="${f(18 * k)}"/>
    </filter>
    <filter id="blurTiny" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="${f(7 * k)}"/>
    </filter>
  </defs>
  ${tile ? '<rect width="1024" height="1024" rx="232" fill="#000000"/>' : ''}
  <g clip-path="url(#sphereClip)">
    <circle cx="512" cy="512" r="${r}" fill="url(#body)"/>
    <ellipse cx="512" cy="${f(512 + 224 * k)}" rx="${f(214 * k)}" ry="${f(104 * k)}" fill="url(#bounce)" filter="url(#blurSoft)"/>
    <ellipse cx="512" cy="${f(512 - 146 * k)}" rx="${f(306 * k)}" ry="${f(190 * k)}" fill="url(#sheen)" filter="url(#blurSoft)"/>
    <ellipse cx="512" cy="${f(512 - 220 * k)}" rx="${f(198 * k)}" ry="${f(66 * k)}" fill="url(#glint)" filter="url(#blurTiny)"/>
    <ellipse cx="512" cy="${f(512 + 54 * k)}" rx="${f(330 * k)}" ry="${f(60 * k)}" fill="${palette.seam}" opacity="0.22" filter="url(#blurSoft)"/>
    <circle cx="512" cy="512" r="${r}" fill="url(#vignette)"/>
  </g>
  <circle cx="512" cy="512" r="${f(r - 2 * k)}" fill="none" stroke="${palette.rim}" stroke-width="${f(4 * k)}" opacity="0.7"/>
</svg>`;
}

// Desktop icon: rounded black tile, orb at the original proportion (68% of the tile).
const APP_SVG = () => orbSvg({ r: 348, tile: true });
// Android legacy launcher mipmaps: same rounded tile, orb a touch larger.
const ANDROID_LEGACY_SVG = () => orbSvg({ r: 372, tile: true });
// Android adaptive foreground (108dp layer, visible 72dp): orb = 54dp → 75% of the visible area.
const ANDROID_FG_SVG = () => orbSvg({ r: 256, tile: false });
// Tray: orb only, filling the slot.
const traySvg = (palette) => orbSvg({ r: 460, tile: false, palette });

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
  const html = `<html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px">${svg}</div></body></html>`;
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

// Web favicon (also prevents the dev-server 404).
const PUBLIC = path.resolve('public');
mkdirSync(PUBLIC, { recursive: true });
writeFileSync(path.join(PUBLIC, 'favicon.png'), await render(APP_SVG(), 64));

// 1024 px preview for design review (not shipped).
if (existsSync(path.resolve('research'))) {
  writeFileSync(path.resolve('research/icon-preview.png'), await render(APP_SVG(), 1024));
}

// ---- Tray icons (light = bright orb for dark taskbar; dark = deeper orb for light taskbar) ----
const traySizes = [16, 20, 24, 32, 40, 48];
for (const [name, palette] of [
  ['tray-light', PALETTES.trayLight],
  ['tray-dark', PALETTES.trayDark],
]) {
  const entries = [];
  for (const s of traySizes) entries.push({ size: s, png: await render(traySvg(palette), s) });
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
    const png = await render(ANDROID_LEGACY_SVG(), size);
    writeFileSync(path.join(dir, 'ic_launcher.png'), png);
    // Pre-API-26 devices have no adaptive icons; roundIcon must also resolve there.
    writeFileSync(path.join(dir, 'ic_launcher_round.png'), png);
  }
  // 432 px at xxxhdpi = 108 dp (the adaptive-icon foreground layer size).
  const fgDir = path.join(ANDROID_RES, 'drawable-xxxhdpi');
  mkdirSync(fgDir, { recursive: true });
  writeFileSync(path.join(fgDir, 'ic_launcher_foreground.png'), await render(ANDROID_FG_SVG(), 432));
  console.log('android icons written to', ANDROID_RES);
}

await browser.close();
console.log('icons written to', OUT);
