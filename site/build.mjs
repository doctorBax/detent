// Static site builder for the Dizo website (RU + EN) → site/dist.
// Run: node site/build.mjs
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ru from './content/ru.mjs';
import en from './content/en.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(HERE, 'dist');
const SHOTS = path.join(HERE, 'assets', 'shots');

const releases = JSON.parse(readFileSync(path.join(HERE, 'content', 'releases.json'), 'utf8'));
const latest = releases[0];
if (!latest) throw new Error('releases.json is empty');

const CONTENT = { ru, en };
const LOCALE = { ru: 'ru-RU', en: 'en-GB' };
const LIVE_REPO = 'https://github.com/doctorBax/dizo';
const LIVE_RELEASES = `${LIVE_REPO}/releases`;
const LIVE_LATEST = `${LIVE_REPO}/releases/latest`;
const LIVE_ISSUES = `${LIVE_REPO}/issues`;

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const fill = (str, vars) => String(str).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`));
const formatDate = (iso, lang) => {
  const parts = new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).formatToParts(new Date(iso));
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('day')} ${get('month')} ${get('year')}`;
};
const formatDateTime = (iso, lang) => {
  const d = new Date(iso);
  const time = new Intl.DateTimeFormat(LOCALE[lang], { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }).format(d);
  return `${formatDate(iso, lang)}, ${time} UTC`;
};
const formatSize = (bytes, lang) =>
  `${(bytes / 1048576).toLocaleString(LOCALE[lang], { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${lang === 'en' ? 'MB' : 'МБ'}`;

const BRAND_ICON = (asset, cls = 'brand-icon', size = 30) =>
  `<img class="${cls}" src="${asset('icon-256.png')}" alt="" width="${size}" height="${size}" decoding="async">`;

/** Interactive orb button: same idle/active (:D ↔ :\) cross-fade as the About screen button in the app. */
const orbButton = (asset, ui, cls = '') => `<button class="orb-btn${cls ? ` ${cls}` : ''}" type="button" data-orb-toggle data-orb="active" aria-pressed="true" aria-label="${esc(ui.orbOn)}" title="${esc(ui.orbHint)}" data-orb-on="${esc(ui.orbOn)}" data-orb-off="${esc(ui.orbOff)}">
          <img class="orb-btn__orb orb-btn__orb--idle" src="${asset('orb-sphere-idle.webp')}" width="512" height="512" alt="" draggable="false">
          <img class="orb-btn__orb orb-btn__orb--active" src="${asset('orb-sphere-active.webp')}" width="512" height="512" alt="" draggable="false">
          <img class="orb-btn__label orb-btn__label--idle" src="${asset('orb-label-idle.webp')}" width="512" height="512" alt="" draggable="false">
          <img class="orb-btn__label orb-btn__label--active" src="${asset('orb-label-active.webp')}" width="512" height="512" alt="" draggable="false">
        </button>`;

/** One logical shot, two pre-rendered files: light/dark pairs swapped purely with CSS. */
function themedShot(asset, base, alt, { kind = 'phone', eager = false } = {}) {
  const phone = kind === 'phone';
  const w = phone ? 660 : 1120;
  const h = phone ? 1374 : 760;
  const big = phone ? 1320 : 2240;
  const sizes = phone ? '(max-width: 620px) 264px, 320px' : '(max-width: 760px) 92vw, 540px';
  const at = eager ? ' fetchpriority="high"' : ' decoding="async"';
  const img = (theme) => {
    const small = asset(`shots/${base}-${theme}-${w}.webp`);
    const large = asset(`shots/${base}-${theme}-${big}.webp`);
    return `<img class="shot shot--${theme} shot--${kind}" src="${small}" srcset="${small} ${w}w, ${large} ${big}w" sizes="${sizes}" alt="${esc(alt)}" width="${w}" height="${h}"${at}>`;
  };
  return img('dark') + img('light');
}

const SUN_SVG = `<svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/></svg>`;
const MOON_SVG = `<svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.2A8.2 8.2 0 0 1 9.8 4a8.2 8.2 0 1 0 10.2 10.2Z"/></svg>`;

const PAGES = ['index.html', 'docs.html', 'changelog.html', 'privacy.html'];

/** Footnote reference: the visible marker is *, ** or ***; screen readers get the localized label. */
function fnRef(c, n, star, withId = false) {
  const label = fill(c.home.footnotes.refLabel, { n });
  return `<sup class="fn-sup"><a class="fn-ref" href="#fn-${n}"${withId ? ` id="fnref-${n}"` : ''} aria-label="${esc(label)}">${star}</a></sup>`;
}

function renderFootnotes(c) {
  const f = c.home.footnotes;
  const stars = ['*', '**', '***'];
  const items = f.items
    .map(
      (text, i) =>
        `<li id="fn-${i + 1}"><span class="fn-star" aria-hidden="true">${stars[i]}</span><span>${text}</span></li>`
    )
    .join('');
  return `<section class="footnotes" id="footnotes" aria-labelledby="footnotes-h">
    <div class="wrap">
      <h2 id="footnotes-h">${esc(f.label)}</h2>
      <ol class="footnotes-list">${items}</ol>
    </div>
  </section>`;
}

// Cache-bust the two unhashed assets GitHub Pages caches for 10 minutes.
const ASSET_V = createHash('sha256')
  .update(readFileSync(path.join(HERE, 'assets', 'styles.css')))
  .update(readFileSync(path.join(HERE, 'assets', 'site.js')))
  .digest('hex')
  .slice(0, 8);

function relAsset(lang, file) {
  const q = file === 'styles.css' || file === 'site.js' ? `?v=${ASSET_V}` : '';
  return `${lang === 'en' ? '../' : ''}assets/${file}${q}`;
}

function layout(lang, page, content, body, bodyClass = '') {
  const c = content;
  const ui = c.ui;
  const asset = (f) => relAsset(lang, f);
  const altLang = lang === 'ru' ? 'en' : 'ru';
  const altHref = lang === 'ru' ? `en/${page}` : `../${page}`;
  const altLabel = lang === 'ru' ? 'EN' : 'RU';
  const navItems = [
    ['index.html#features', ui.nav.features, ''],
    ['index.html#download', ui.nav.download, ''],
    ['docs.html', ui.nav.docs, 'docs.html'],
    ['changelog.html', ui.nav.changelog, 'changelog.html'],
  ];
  const navHtml = navItems
    .map(([href, label, match]) => `<a href="${href}"${match === page ? ' aria-current="page"' : ''}>${esc(label)}</a>`)
    .join('');
  const footerCols = c.footer.columns
    .map(
      (col) =>
        `<div class="footer-col"><h2>${esc(col.title)}</h2><ul>${col.links
          .map((l) => `<li><a href="${l.href}"${l.external ? ' rel="noopener"' : ''}>${esc(l.label)}</a></li>`)
          .join('')}</ul></div>`
    )
    .join('');
  const meta = c.meta[page] || c.meta.index;
  const themeInit = `<script>(function(){try{var t=localStorage.getItem('dizo-theme');if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t);}catch(e){}})();</script>`;
  return `<!doctype html>
<html lang="${c.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(meta.title)}</title>
<meta name="description" content="${esc(meta.description)}">
<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta property="og:title" content="${esc(meta.title)}">
<meta property="og:description" content="${esc(meta.description)}">
<meta property="og:type" content="website">
<link rel="icon" type="image/png" href="${asset('favicon.png')}">
<link rel="apple-touch-icon" href="${asset('icon-256.png')}">
<link rel="preload" href="${asset('fonts/Onest-Variable.ttf')}" as="font" type="font/ttf" crossorigin>
<link rel="stylesheet" href="${asset('styles.css')}">
${themeInit}
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
<a class="skip-link" href="#main">${esc(ui.skip)}</a>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="index.html" aria-label="${esc(ui.brandLabel)}">${BRAND_ICON(asset)}<span>dizo</span></a>
    <nav class="site-nav" aria-label="${esc(ui.navLabel)}">${navHtml}<a href="${LIVE_REPO}" rel="noopener">GitHub</a></nav>
    <div class="header-tools">
      <a class="lang-link" href="${altHref}" lang="${altLang}" hreflang="${altLang}">${altLabel}</a>
      <button class="theme-toggle" type="button" data-theme-toggle hidden aria-label="${esc(ui.themeToDark)}" title="${esc(ui.themeToDark)}" data-to-light="${esc(ui.themeToLight)}" data-to-dark="${esc(ui.themeToDark)}"><span class="theme-toggle__thumb" aria-hidden="true"></span><span class="theme-toggle__opt theme-toggle__opt--sun">${SUN_SVG}</span><span class="theme-toggle__opt theme-toggle__opt--moon">${MOON_SVG}</span></button>
    </div>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
  <div class="wrap footer-grid">
    <div class="footer-brand">
      <div class="brand footer-brand__brand">
        ${orbButton(asset, ui, 'orb-btn--footer')}
        <a class="brand-word" href="index.html">dizo</a>
      </div>
      <p>${esc(c.footer.brandText)}</p>
    </div>
    ${footerCols}
  </div>
  ${page === 'index.html' ? renderFootnotes(c) : ''}
  <div class="wrap footer-bottom"><p>${esc(c.footer.bottomLeft)}</p><p>${esc(c.footer.bottomRight)}</p></div>
</footer>
<script src="${asset('site.js')}" defer></script>
</body>
</html>
`;
}

// ---------- downloads ----------
function downloadData(lang) {
  const assets = latest.assets || [];
  const find = (re) => assets.find((a) => re.test(a.name));
  return {
    version: latest.version,
    date: formatDate(latest.publishedAt, lang),
    releaseUrl: latest.url || LIVE_RELEASES,
    win: find(/^Dizo-Setup-.*\.exe$/i),
    macArm: find(/arm64\.dmg$/i),
    macX64: find(/x64\.dmg$/i),
    apk: find(/android.*\.apk$/i),
  };
}

function downloadSection(c, lang) {
  const d = c.home.download;
  const asset = (f) => relAsset(lang, f);
  const dl = downloadData(lang);
  const fileItem = (a) => (a ? `<span class="file-item"><span>${esc(a.name)}</span><span>${esc(formatSize(a.size, lang))}</span></span>` : '');
  const btn = (a, label, cls) =>
    a
      ? `<a class="btn ${cls}" href="${esc(a.url)}" download>${esc(label)}</a>`
      : `<a class="btn ${cls}" href="${esc(dl.releaseUrl)}" rel="noopener">${esc(label)} (GitHub)</a>`;
  const meta = fill(d.meta, { version: dl.version, date: dl.date });
  const fileFallback = `<span class="file-item"><span>${esc(latest.tag)}</span></span>`;
  return `<section id="download" class="section download">
  <div class="wrap">
    <header class="section-head download-head">
      <div>
        <h2>${esc(d.heading)}</h2>
        <p class="section-lead">${d.lead}${fnRef(c, 3, '***', true)}</p>
      </div>
      <div class="download-side">
        <div class="orb-mark">${orbButton(asset, c.ui, 'orb-btn--download')}</div>
        <p class="download-meta">${esc(meta)}</p>
      </div>
    </header>
    <div class="platforms">
      <article class="platform" id="windows">
        <h3>Windows</h3>
        <p class="platform-meta">${esc(d.win.meta)}</p>
        ${btn(dl.win, d.win.cta, 'btn--primary btn--block')}
        <p class="file">${dl.win ? fileItem(dl.win) : fileFallback}</p>
        <p class="fine">${esc(d.win.note)}</p>
      </article>
      <article class="platform" id="macos">
        <h3>macOS</h3>
        <p class="platform-meta">${esc(d.mac.meta)}</p>
        <div class="platform-btns">
          ${btn(dl.macArm, d.mac.armCta, 'btn--primary')}
          ${btn(dl.macX64, d.mac.intelCta, 'btn--ghost')}
        </div>
        <p class="file">${dl.macArm ? fileItem(dl.macArm) : fileFallback}${fileItem(dl.macX64)}</p>
        <p class="fine">${esc(d.mac.note)}</p>
      </article>
      <article class="platform" id="android">
        <h3>Android</h3>
        <p class="platform-meta">${esc(d.android.meta)}</p>
        ${btn(dl.apk, d.android.cta, 'btn--primary btn--block')}
        <p class="file">${dl.apk ? fileItem(dl.apk) : fileFallback}</p>
        <p class="fine">${esc(d.android.note)}</p>
      </article>
    </div>
    <p class="download-foot"><span>${esc(d.foot)}</span><a href="changelog.html">${esc(d.changelogLink)}</a><a href="${esc(dl.releaseUrl)}" rel="noopener">GitHub Releases</a></p>
  </div>
</section>`;
}

// ---------- home ----------
function renderHome(c, lang) {
  const h = c.home;
  const dl = downloadData(lang);
  const asset = (f) => relAsset(lang, f);
  const facts = h.hero.facts.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value)}</dd></div>`).join('');
  const shotBase = (file) => (lang === 'en' ? `en-${file}` : file);
  const spotlights = h.features.spotlights
    .map((s, i) => {
      const shots = s.shots
        .map((shot) => `<figure class="phone-shot">${themedShot(asset, shotBase(shot.file), shot.alt)}</figure>`)
        .join('');
      const points = s.points.map((p) => `<li><strong>${esc(p.title)}</strong><span>${esc(p.body)}</span></li>`).join('');
      const mediaClass = s.shots.length > 1 ? 'media-row' : 'media-single';
      return `<article class="spotlight${i % 2 ? ' spotlight--flip' : ''}" id="${s.id}">
        <div class="spotlight-copy">
          <h3>${esc(s.title)}</h3>
          <p>${s.lead}</p>
          <ul class="points">${points}</ul>
        </div>
        <figure class="spotlight-media">
          <div class="${mediaClass}">${shots}</div>
          <figcaption>${fnRef(c, 1, '*')} ${fnRef(c, 2, '**')}</figcaption>
        </figure>
      </article>`;
    })
    .join('');
  const show = h.features.showcase;
  const showcaseShots = show.shots
    .map((shot) => `<figure class="device device--desktop">${themedShot(asset, shotBase(shot.file), shot.alt, { kind: 'desktop' })}</figure>`)
    .join('');
  const extras = h.features.extras.items
    .map((it) => `<div class="extras-item"><h4>${esc(it.title)}</h4><p>${it.body}</p></div>`)
    .join('');
  const steps = h.start.steps
    .map((st, i) => `<li><span class="step-n" aria-hidden="true">${i + 1}</span><div><h3>${esc(st.title)}</h3><p>${esc(st.body)}</p></div></li>`)
    .join('');
  const heroCta = fill(h.hero.ctaDownload, { version: dl.version });
  const vers = esc(latest.version);

  return `<section class="hero">
  <div class="wrap hero-grid">
    <div class="hero-copy">
      <h1>${esc(h.hero.h1)}</h1>
      <p class="lead">${esc(h.hero.lead)}</p>
      <div class="actions">
        <a class="btn btn--primary" href="#download">${esc(heroCta)}</a>
        <a class="btn btn--ghost" href="docs.html">${esc(h.hero.ctaDocs)}</a>
      </div>
      <dl class="hero-facts">${facts}</dl>
    </div>
    <div class="hero-art">
      ${themedShot(asset, shotBase(h.hero.phoneShot), h.hero.phoneAlt, { eager: true })}
      <p class="hero-note">${fnRef(c, 1, '*', true)} ${fnRef(c, 2, '**', true)}</p>
    </div>
  </div>
</section>
<section id="features" class="section">
  <div class="wrap">
    <header class="section-head">
      <h2>${esc(h.features.heading)}</h2>
      <p class="section-lead">${h.features.lead}</p>
    </header>
    <div class="spotlights">${spotlights}</div>
    <div class="showcase">
      <h3>${esc(show.heading)}</h3>
      <p class="section-lead">${esc(show.lead)}</p>
      <div class="showcase-grid">${showcaseShots}</div>
      <p class="showcase-note">${fnRef(c, 1, '*')} ${fnRef(c, 2, '**')}</p>
    </div>
    <div class="extras">
      <h3>${esc(h.features.extras.heading)}</h3>
      <div class="extras-grid">${extras}</div>
    </div>
  </div>
</section>
${downloadSection(c, lang)}
<section class="section start" id="start">
  <div class="wrap start-grid">
    <div>
      <h2>${esc(h.start.heading)}</h2>
      <p class="section-lead">${esc(h.start.lead)}</p>
      <a class="btn btn--ghost start-cta" href="docs.html">${esc(h.start.cta)}</a>
    </div>
    <ol class="steps">${steps}</ol>
  </div>
</section>`;
}

// ---------- docs / privacy ----------
function renderDocPage(c, lang, page) {
  const p = c[page];
  const asset = (f) => relAsset(lang, f);
  const toc = p.sections
    .map((s) => `<li><a href="#${s.id}">${esc(s.title)}</a></li>`)
    .join('');
  const sections = p.sections
    .map((s) => `<section id="${s.id}" aria-labelledby="${s.id}-h"><h2 id="${s.id}-h">${esc(s.title)}</h2>${s.html}</section>`)
    .join('');
  const updated = p.updated ? `<p class="meta">${esc(p.updated)}</p>` : '';
  return `<div class="page-head">
  <div class="wrap">
    <h1>${esc(p.title)}</h1>
    <p class="lead">${p.lead}</p>
    ${updated}
  </div>
</div>
<div class="wrap docs-layout">
  <nav class="toc" aria-label="${esc(p.tocLabel)}">
    <h2>${esc(p.tocLabel)}</h2>
    <ol>${toc}</ol>
  </nav>
  <div class="prose">${sections}</div>
</div>`;
}

// ---------- changelog ----------
function inlineMd(text) {
  let s = esc(text);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" rel="noopener">$1</a>');
  return s;
}

function mdToHtml(src) {
  const lines = String(src)
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const out = [];
  let para = [];
  let list = [];
  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${inlineMd(para.join(' '))}</p>`);
      para = [];
    }
  };
  const flushList = () => {
    if (list.length) {
      out.push(`<ul>${list.map((li) => `<li>${inlineMd(li)}</li>`).join('')}</ul>`);
      list = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const t = line.trim();
    if (!t) {
      flushPara();
      flushList();
      continue;
    }
    let m;
    if ((m = t.match(/^#{2,4}\s+(.*)$/))) {
      flushPara();
      flushList();
      out.push(`<h3>${inlineMd(m[1])}</h3>`);
    } else if ((m = t.match(/^[-*]\s+(.*)$/))) {
      flushPara();
      list.push(m[1]);
    } else if (/^\s{2,}\S/.test(line) && list.length) {
      list[list.length - 1] += ' ' + t;
    } else if (/^\s{2,}\S/.test(line) && para.length) {
      para.push(t);
    } else {
      flushList();
      para.push(t);
    }
  }
  flushPara();
  flushList();
  return out.join('\n');
}

function slugVersion(v) {
  return 'v' + String(v).replace(/[^0-9a-zA-Z]+/g, '-');
}

function renderChangelog(c) {
  const p = c.changelog;
  const releaseBody = (r, idx) => {
    let body = String(r.body || '').trim();
    const firstLine = body.split('\n')[0] || '';
    if (/^#{2,4}\s+/.test(firstLine) && (firstLine.includes(r.version) || firstLine.includes(r.name))) {
      body = body.split('\n').slice(1).join('\n').trim();
    } else if (firstLine === r.name) {
      body = body.split('\n').slice(1).join('\n').trim();
    }
    const date = formatDateTime(r.publishedAt, c.htmlLang);
    const id = slugVersion(r.version);
    const label = `${r.name} — ${p.githubLabel}`;
    const link = `<a class="release-link" href="${esc(r.url)}" rel="noopener" aria-label="${esc(label)}">${esc(p.githubLabel)}</a>`;
    if (idx < 2) {
      return `<article class="release" id="${id}">
      <header class="release-head">
        <h2>${esc(r.name)}</h2>
        <span class="release-date"><time datetime="${esc(r.publishedAt)}">${esc(date)}</time></span>
        ${idx === 0 ? `<span class="release-latest">${esc(p.latestLabel)}</span>` : ''}
        ${link}
      </header>
      <div class="notes">${mdToHtml(body)}</div>
    </article>`;
    }
    return `<details class="release release--folded" id="${id}">
      <summary class="release-head">
        <span class="release-title">${esc(r.name)}</span>
        <span class="release-date"><time datetime="${esc(r.publishedAt)}">${esc(date)}</time></span>
      </summary>
      <div class="notes">${mdToHtml(body)}</div>
      <p class="release-more">${link}</p>
    </details>`;
  };
  const items = releases.map(releaseBody);
  const tocItems = releases.map((r) => `<li><a href="#${slugVersion(r.version)}">${esc(r.version)}</a></li>`).join('');
  return `<div class="page-head">
  <div class="wrap">
    <h1>${esc(p.title)}</h1>
    <p class="lead">${p.lead}</p>
  </div>
</div>
<div class="wrap changelog-layout">
  <nav class="toc" aria-label="${esc(p.tocLabel)}">
    <h2>${esc(p.tocLabel)}</h2>
    <ol>${tocItems}<li><a href="${LIVE_RELEASES}" rel="noopener">GitHub Releases</a></li></ol>
  </nav>
  <div>${items.join('\n')}</div>
</div>`;
}

// ---------- build ----------
function copyStatic() {
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(path.join(DIST, 'assets', 'fonts'), { recursive: true });
  mkdirSync(path.join(DIST, 'assets', 'shots'), { recursive: true });
  mkdirSync(path.join(DIST, 'en'), { recursive: true });
  cpSync(path.join(HERE, 'assets', 'styles.css'), path.join(DIST, 'assets', 'styles.css'));
  cpSync(path.join(HERE, 'assets', 'site.js'), path.join(DIST, 'assets', 'site.js'));
  for (const f of ['orb-sphere-idle.webp', 'orb-sphere-active.webp', 'orb-label-idle.webp', 'orb-label-active.webp']) {
    cpSync(path.join(HERE, 'assets', f), path.join(DIST, 'assets', f));
  }
  cpSync(SHOTS, path.join(DIST, 'assets', 'shots'), { recursive: true });
  const fontDir = path.join(ROOT, 'src', 'assets', 'fonts');
  for (const f of ['Onest-Variable.ttf', 'GolosText-Variable.ttf', 'OFL-Onest.txt', 'OFL-GolosText.txt']) {
    const src = path.join(fontDir, f);
    if (!existsSync(src)) throw new Error(`missing font file ${src}`);
    cpSync(src, path.join(DIST, 'assets', 'fonts', f));
  }
  mkdirSync(path.join(DIST, 'assets', 'frames'), { recursive: true });
  cpSync(path.join(HERE, 'assets', 'frames', 'LICENSE-screenflow.txt'), path.join(DIST, 'assets', 'frames', 'LICENSE-screenflow.txt'));
  cpSync(path.join(ROOT, 'public', 'favicon.png'), path.join(DIST, 'assets', 'favicon.png'));
  cpSync(path.join(ROOT, 'resources', 'icons', '256x256.png'), path.join(DIST, 'assets', 'icon-256.png'));
}

function renderPage(lang, page, content) {
  if (page === 'index.html') return renderHome(content, lang);
  if (page === 'docs.html' || page === 'privacy.html') return renderDocPage(content, lang, page.replace('.html', ''));
  if (page === 'changelog.html') return renderChangelog(content);
  throw new Error(`unknown page ${page}`);
}

copyStatic();
for (const lang of ['ru', 'en']) {
  const c = CONTENT[lang];
  for (const page of PAGES) {
    const html = layout(lang, page, c, renderPage(lang, page, c));
    const out = lang === 'ru' ? path.join(DIST, page) : path.join(DIST, 'en', page);
    writeFileSync(out, html);
  }
}
console.log(`site built: ${PAGES.length * 2} pages, latest ${latest.version} → ${DIST}`);
