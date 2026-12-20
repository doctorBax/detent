// Generates app + tray icons (PNG/ICO) from a vector SVG using the installed Chrome via Playwright.
// Output: resources/icons/{icon.ico, icon.png, 256x256.png}
//         resources/icons/tray-{idle|green|blue|cyan|amber|pink|mono}-{light|dark}.{ico,png}
//         public/favicon.png
//         android/app/res/mipmap-*/ic_launcher[_round].png, drawable-xxxhdpi/ic_launcher_foreground.png
//
// Design — the Dizo orb: a glossy green glass sphere with a flat white «:D» wrapped over it
// (center undistorted, edges compressed & bending). Windows icons ship the orb alone on a
// transparent field (≈89% of the canvas); the macOS Dock icon and Android legacy mipmaps keep the
// black rounded tile; Android's adaptive foreground carries the orb alone on the black background.
// Tray icons stay plain orbs (no label).
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const GOLOS_B64 = readFileSync(path.resolve('src/assets/fonts/GolosText-Variable.ttf')).toString('base64');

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

};

const stops = (list) => list.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('');

// ---------- Tray palettes (idle grey + one per accent, two taskbar variants) ----------
// Naming: `-light` = bright orb for a dark Windows taskbar; `-dark` = deeper orb for a light one.
const TRAY_ACCENTS = {
  green: { light: '#30d158', dark: '#1f8a3e' },
  blue: { light: '#3f9eff', dark: '#1565c0' },
  cyan: { light: '#32d0df', dark: '#0b7f8a' },
  amber: { light: '#ffb02e', dark: '#b25e00' },
  pink: { light: '#ff6fa5', dark: '#c2185b' },
  mono: { light: '#f5f5f7', dark: '#111113' },
};
const TRAY_IDLE = { light: '#a9acb4', dark: '#6c6f77' };

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function mix(a, b, t) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Neutral-overlay glossy orb built around a single base colour (fits all accents + grey). */
function trayPalette(base, variant) {
  const white = '#ffffff';
  const black = '#000000';
  const l = (t) => mix(base, white, t);
  const d = (t) => mix(base, black, t);
  const lite = variant === 'light';
  return {
    body: [
      ['0%', l(lite ? 0.2 : 0.1)],
      ['32%', base],
      ['64%', d(0.22)],
      ['86%', d(0.42)],
      ['100%', d(0.68)],
    ],
    sheen: [
      ['0%', mix(white, base, 0.04), 1],
      ['10%', mix(white, base, 0.12), 1],
      ['20%', l(0.7), 1],
      ['32%', l(0.5), 1],
      ['45%', l(0.28), 1],
      ['58%', l(0.07), 1],
      ['72%', d(0.16), 1],
      ['86%', d(0.36), 1],
      ['100%', d(0.5), 0],
    ],
    glint: [
      ['0%', '#ffffff', 1],
      ['20%', mix(white, base, 0.06), 1],
      ['45%', mix(white, base, 0.22), 1],
      ['70%', l(0.5), 0.8],
      ['100%', l(0.35), 0],
    ],
    bounce: [
      ['0%', l(0.18), 0],
      ['30%', l(0.24), 0.25],
      ['60%', l(0.32), 0.6],
      ['85%', l(0.42), 0.92],
      ['100%', l(0.28), 0.5],
    ],
    vignette: [
      ['0%', mix(black, base, 0.18), 0],
      ['68%', mix(black, base, 0.18), 0],
      ['86%', mix(black, base, 0.14), 0.34],
      ['96%', mix(black, base, 0.1), 0.72],
      ['100%', mix(black, base, 0.06), 0.9],
    ],
    seam: d(0.68),
    rim: d(0.55),
  };
}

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

// macOS Dock icon + Android legacy launcher mipmaps: rounded black tile, orb at 68%.
const APP_SVG = () => orbSvg({ r: 348, tile: true });
// Windows desktop/shortcut/installer/window icon: orb alone on a transparent field, sized to fill
// the icon grid (≈89% diameter) so it stays readable at 16–32 px in Explorer and the taskbar.
const WIN_R = 456;
const WIN_SVG = () => orbSvg({ r: WIN_R, tile: false });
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

let renderPage = null;
async function render(svg, size) {
  if (!renderPage) renderPage = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await renderPage.setViewportSize({ width: size, height: size });
  const html = `<html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px">${svg}</div></body></html>`;
  await renderPage.setContent(html);
  await renderPage.waitForTimeout(40);
  return renderPage.screenshot({ omitBackground: true, type: 'png', clip: { x: 0, y: 0, width: size, height: size } });
}

// ---- App icon: orb + wrapped flat white «:D» label ----
// The label lives in a 420×420 canvas centered on the sphere and is barrel-warped exactly like
// the in-app orb timer (center untouched, edges compressed/bent), then CSS-scaled with the orb
// radius so every icon variant keeps the approved 1024×1024 proportion.
function appIconHtml(svg, r, size) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family:'Golos'; src:url(data:font/ttf;base64,${GOLOS_B64}) format('truetype'); font-weight:400 900; }
html,body { margin:0; padding:0; background:transparent; }
.icon { position:relative; width:1024px; height:1024px; transform-origin:0 0; transform:scale(${size / 1024}); }
.icon > svg { position:absolute; left:0; top:0; width:1024px; height:1024px; display:block; }
.overlay { position:absolute; left:${512 - r}px; top:${512 - r}px; width:${2 * r}px; height:${2 * r}px; display:block; }
</style></head><body>
<div class="icon">
  ${svg}
  <canvas class="overlay" id="ov" width="420" height="420"></canvas>
</div>
<script>
window.__ready = false;
(async () => {
  await document.fonts.load('680 380px Golos');
  await document.fonts.ready;
  const T = 672, TC = T / 2;
  const tex = document.createElement('canvas');
  tex.width = tex.height = T;
  const tc = tex.getContext('2d');
  tc.fillStyle = '#ffffff';
  tc.save();
  tc.translate(TC, TC + 10);
  tc.scale(1, 1.08);
  tc.font = '680 380px Golos';
  tc.textAlign = 'center';
  tc.textBaseline = 'middle';
  tc.fillText(':D', 0, 0);
  tc.restore();
  const src = tc.getImageData(0, 0, T, T).data;
  const out = document.getElementById('ov');
  const W = out.width, OC = W / 2, R = 210;
  const oc = out.getContext('2d');
  const img = oc.createImageData(W, W);
  const dst = img.data;
  const sample = (x, y, ch) => {
    if (x < 0 || y < 0 || x >= T - 1 || y >= T - 1) return 0;
    const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy;
    const i00 = (iy * T + ix) * 4 + ch, i10 = i00 + 4, i01 = i00 + T * 4, i11 = i01 + 4;
    return (src[i00] * (1 - fx) + src[i10] * fx) * (1 - fy) + (src[i01] * (1 - fx) + src[i11] * fx) * fy;
  };
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - OC, dy = y + 0.5 - OC;
      const r = Math.hypot(dx, dy) / R;
      if (r >= 0.999) continue;
      const k = 1 + 0.65 * r * r;
      const sx = TC + dx * k, sy = TC + dy * k;
      const a = sample(sx, sy, 3);
      if (a <= 0) continue;
      const di = (y * W + x) * 4;
      dst[di] = sample(sx, sy, 0);
      dst[di + 1] = sample(sx, sy, 1);
      dst[di + 2] = sample(sx, sy, 2);
      dst[di + 3] = a;
    }
  }
  oc.putImageData(img, 0, 0);
  window.__ready = true;
})();
</script>
</body></html>`;
}

let iconPage = null;
async function renderAppIcon(svg, r, size) {
  if (!iconPage) iconPage = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
  await iconPage.setViewportSize({ width: size, height: size });
  await iconPage.setContent(appIconHtml(svg, r, size), { waitUntil: 'load' });
  await iconPage.waitForFunction(() => window.__ready === true, null, { timeout: 5000 });
  await iconPage.waitForTimeout(40);
  return iconPage.screenshot({ omitBackground: true, type: 'png', clip: { x: 0, y: 0, width: size, height: size } });
}

// ---- App icon (Windows ICO = transparent orb; PNG for macOS Dock = black tile) ----
const APP_R = 348;
const appSizes = [16, 24, 32, 48, 64, 128, 256];
const winEntries = [];
for (const s of appSizes) winEntries.push({ size: s, png: await renderAppIcon(WIN_SVG(), WIN_R, s) });
writeFileSync(path.join(OUT, 'icon.ico'), buildIco(winEntries));
writeFileSync(path.join(OUT, 'icon.png'), await renderAppIcon(APP_SVG(), APP_R, 512));
writeFileSync(path.join(OUT, '256x256.png'), winEntries.find((e) => e.size === 256).png);

// Web favicon and site logo (also prevents the dev-server 404): the same transparent orb as Windows.
const PUBLIC = path.resolve('public');
mkdirSync(PUBLIC, { recursive: true });
writeFileSync(path.join(PUBLIC, 'favicon.png'), await renderAppIcon(WIN_SVG(), WIN_R, 64));

// 1024 px preview for design review (not shipped).
if (existsSync(path.resolve('research'))) {
  writeFileSync(path.resolve('research/icon-preview.png'), await renderAppIcon(APP_SVG(), APP_R, 1024));
}

// ---- Tray icons: idle grey + accent-coloured active, for dark (`-light`) and light (`-dark`) taskbars ----
const traySizes = [16, 20, 24, 32, 40, 48];
const trayPngs = {};
for (const variant of ['light', 'dark']) {
  const jobs = [
    [`tray-idle-${variant}`, TRAY_IDLE[variant]],
    ...Object.entries(TRAY_ACCENTS).map(([accent, cols]) => [`tray-${accent}-${variant}`, cols[variant]]),
  ];
  for (const [name, base] of jobs) {
    const entries = [];
    const svg = traySvg(trayPalette(base, variant));
    for (const s of traySizes) entries.push({ size: s, png: await render(svg, s) });
    writeFileSync(path.join(OUT, `${name}.ico`), buildIco(entries));
    const png = entries.find((e) => e.size === 32).png;
    writeFileSync(path.join(OUT, `${name}.png`), png);
    trayPngs[name] = png;
  }
}
// Legacy aliases kept for older references: green active.
writeFileSync(path.join(OUT, 'tray-light.ico'), readFileSync(path.join(OUT, 'tray-green-light.ico')));
writeFileSync(path.join(OUT, 'tray-dark.ico'), readFileSync(path.join(OUT, 'tray-green-dark.ico')));
writeFileSync(path.join(OUT, 'tray-light.png'), trayPngs['tray-green-light']);
writeFileSync(path.join(OUT, 'tray-dark.png'), trayPngs['tray-green-dark']);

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
    const png = await renderAppIcon(ANDROID_LEGACY_SVG(), 372, size);
    writeFileSync(path.join(dir, 'ic_launcher.png'), png);
    // Pre-API-26 devices have no adaptive icons; roundIcon must also resolve there.
    writeFileSync(path.join(dir, 'ic_launcher_round.png'), png);
  }
  // 432 px at xxxhdpi = 108 dp (the adaptive-icon foreground layer size).
  const fgDir = path.join(ANDROID_RES, 'drawable-xxxhdpi');
  mkdirSync(fgDir, { recursive: true });
  writeFileSync(path.join(fgDir, 'ic_launcher_foreground.png'), await renderAppIcon(ANDROID_FG_SVG(), 256, 432));
  console.log('android icons written to', ANDROID_RES);
}

await browser.close();
console.log('icons written to', OUT);
