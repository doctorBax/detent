// Electron main process: protocol, single instance, window, tray, IPC, power events, lifecycle.
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, screen, shell, Tray, ipcMain } from 'electron';
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AppController } from './controller';
import { curlFetch } from './net/curl-fetch';
import { netRequestFetch } from './net/net-request-fetch';
import { trayIconName } from './tray-state';
import { installTrayMenuGuard } from './tray-guard';
import type { AppChoice, AppSettings, RendererCommand, TunnelSnapshot } from '../shared/types';

const APP_ID = 'com.dizo.app';
const AUTO_ARGS = ['--autostart', '--minimized'];

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);
  bootstrapApp().catch((e) => {
    console.error('fatal startup error', e);
    dialog.showErrorBox('Dizo', `Не удалось запустить приложение:\n${String(e)}`);
    app.quit();
  });
}

function isElevated(): boolean {
  if (process.platform !== 'win32') return typeof process.getuid === 'function' && process.getuid() === 0;
  const sys = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const r = spawnSync(path.join(sys, 'fltmc.exe'), [], { windowsHide: true, timeout: 4000 });
  if (r.status === 0) return true;
  const w = spawnSync(path.join(sys, 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, encoding: 'latin1', timeout: 4000 });
  return /S-1-16-(12288|16384)/.test(w.stdout ?? '');
}

let controller: AppController | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let shuttingDown = false;
let trayTipTimer: NodeJS.Timeout | null = null;
let trayIconKey = '';
let trayTipLast = '';
let lastTrayMenuAt = 0;
let lastTrayMenuPoint = { x: Number.NaN, y: Number.NaN };
let trayMenuRef: Menu | null = null;
let currentSettings: AppSettings | null = null;

function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../resources');
}

function rendererDir(): string {
  return path.resolve(__dirname, '../renderer');
}

/**
 * One-time migration from the app's previous name/bundle id: if the new profile has no config yet
 * but the old profile directory does, copy the config (servers, subscriptions, settings, identity)
 * and daily traffic so the user keeps their setup after upgrading.
 */
function migrateLegacyUserData(dataDir: string): void {
  try {
    const oldDir = path.join(app.getPath('appData'), 'Detent');
    if (path.resolve(oldDir) === path.resolve(dataDir)) return;
    const src = path.join(oldDir, 'detent.json');
    const dst = path.join(dataDir, 'dizo.json');
    if (!fs.existsSync(src) || fs.existsSync(dst)) return;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.copyFileSync(src, dst);
    const dailyName = 'daily-traffic.json';
    if (fs.existsSync(path.join(oldDir, dailyName)) && !fs.existsSync(path.join(dataDir, dailyName))) {
      fs.copyFileSync(path.join(oldDir, dailyName), path.join(dataDir, dailyName));
    }
  } catch {
    /* migration is best-effort and must never block startup */
  }
}

/** Flatten an error plus its `cause` chain into one short line for logs and the UI. */
function describeError(e: unknown): string {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let depth = 0; cur && depth < 5; depth++) {
    if (cur instanceof Error) {
      const c = cur as Error & { code?: unknown; cause?: unknown };
      if (c.message) parts.push(c.message);
      if (typeof c.code === 'string' && c.code && !parts.includes(c.code)) parts.push(c.code);
      cur = c.cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  return ([...new Set(parts)].join(': ') || String(e)).replace(/\s+/g, ' ').trim();
}

/** A timeout signal that already fired cannot be reused by the next fallback stack: give it a fresh one. */
function withFreshSignal(init?: RequestInit, timeoutMs = 20_000): RequestInit | undefined {
  if (!init) return init;
  const sig = init.signal;
  if (sig && !sig.aborted) return init;
  return { ...init, signal: AbortSignal.timeout(timeoutMs) };
}

/**
 * Old Detent builds left their crash-recovery proxy marker in the Detent profile directory.
 * Pick it up once so an old stale proxy pointing at a dead local port gets restored/cleared.
 */
function migrateLegacyProxyMarker(dataDir: string): void {
  try {
    const oldDir = path.join(app.getPath('appData'), 'Detent');
    const src = path.join(oldDir, 'win-sysproxy.json');
    const dst = path.join(dataDir, 'win-sysproxy.json');
    if (!fs.existsSync(src) || fs.existsSync(dst)) return;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.copyFileSync(src, dst);
    try {
      fs.unlinkSync(src);
    } catch {
      /* best effort */
    }
  } catch {
    /* migration is best-effort and must never block startup */
  }
}

function tl(ru: string, en: string): string {
  const s = currentSettings;
  const lang = s?.language ?? 'system';
  const isRu = lang === 'ru' || (lang === 'system' && app.getLocale().toLowerCase().startsWith('ru'));
  return isRu ? ru : en;
}

function fmtTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${p(h)}:${p(m)}:${p(s)}`;
}

function sessionElapsed(s: TunnelSnapshot): number {
  return s.sessionBaseMs + (s.sessionSince != null ? Math.max(0, Date.now() - s.sessionSince) : 0);
}

function phaseLabelRu(s: TunnelSnapshot): string {
  switch (s.phase) {
    case 'connected':
      return tl('Подключено', 'Connected');
    case 'connecting':
      return tl('Подключение…', 'Connecting…');
    case 'degraded':
      return tl('Связь ухудшилась', 'Degraded');
    case 'switching':
      return tl('Переключение…', 'Switching…');
    case 'reconnecting':
      return tl('Переподключение…', 'Reconnecting…');
    case 'waiting-network':
      return tl('Нет сети', 'No network');
    case 'disconnecting':
      return tl('Отключение…', 'Disconnecting…');
    case 'failed':
      return tl('Ошибка подключения', 'Failed');
    default:
      return tl('Отключено', 'Disconnected');
  }
}

// ---- per-app routing picker: running processes + file icons (desktop) ----
function execFileText(cmd: string, args: string[], timeout = 6000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : String(stdout ?? ''));
    });
  });
}

async function fileIconDataUrl(filePath: string): Promise<string | null> {
  if (!filePath) return null;
  try {
    const img = await app.getFileIcon(filePath, { size: 'normal' });
    if (img.isEmpty()) return null;
    const url = img.toDataURL();
    return url.length <= 120000 ? url : null;
  } catch {
    return null;
  }
}

let processChoicesCache: { at: number; items: AppChoice[] } | null = null;

async function listProcessChoices(): Promise<AppChoice[]> {
  if (processChoicesCache && Date.now() - processChoicesCache.at < 10_000) return processChoicesCache.items;
  const raw: { name?: string; path?: string }[] = [];
  if (process.platform === 'win32') {
    const ps = [
      "$ErrorActionPreference='SilentlyContinue'",
      "$items = Get-Process | ForEach-Object { try { $p = $_.Path } catch { $p = $null }; if ($p) { [pscustomobject]@{ name = [System.IO.Path]::GetFileName($p); path = $p } } } | Sort-Object name -Unique",
      "if ($null -eq $items) { '[]' } elseif ($items -is [System.Array]) { ConvertTo-Json -InputObject $items -Compress } else { ConvertTo-Json -InputObject @($items) -Compress }",
    ].join('; ');
    const out = await execFileText('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    try {
      const parsed = JSON.parse(out || '[]');
      if (Array.isArray(parsed)) raw.push(...parsed);
      else if (parsed && typeof parsed === 'object') raw.push(parsed);
    } catch {
      /* empty list */
    }
  } else {
    const out = await execFileText('/bin/ps', ['-axo', 'comm=']);
    for (const line of out.split(/\r?\n/)) {
      const p = line.trim();
      if (p) raw.push({ path: p });
    }
  }
  const seen = new Map<string, { name: string; path: string }>();
  for (const e of raw) {
    const filePath = typeof e.path === 'string' ? e.path : '';
    const name = (e.name ? String(e.name) : path.basename(filePath)).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    if (/^dizo(\.exe)?$/i.test(name)) continue;
    seen.set(key, { name, path: filePath });
  }
  const sorted = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  const items: AppChoice[] = new Array(sorted.length);
  for (let i = 0; i < sorted.length; i += 8) {
    await Promise.all(
      sorted.slice(i, i + 8).map(async (e, j) => {
        items[i + j] = {
          id: e.name,
          name: e.name,
          label: e.name,
          path: e.path || null,
          icon: e.path ? await fileIconDataUrl(e.path) : null,
        };
      }),
    );
  }
  processChoicesCache = { at: Date.now(), items };
  return items;
}

async function pickExecutableChoice(): Promise<AppChoice | null> {
  const opts: Electron.OpenDialogOptions = {
    title: 'Выбрать исполняемый файл',
    properties: ['openFile'],
    filters:
      process.platform === 'win32'
        ? [
            { name: 'Исполняемые файлы', extensions: ['exe', 'com', 'bat', 'cmd'] },
            { name: 'Все файлы', extensions: ['*'] },
          ]
        : process.platform === 'darwin'
          ? [
              { name: 'Приложения', extensions: ['app'] },
              { name: 'Все файлы', extensions: ['*'] },
            ]
          : undefined,
  };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  let name = path.basename(p);
  if (name.toLowerCase().endsWith('.app')) name = name.slice(0, -4);
  return { id: name, name, label: name, path: p, icon: await fileIconDataUrl(p) };
}

async function bootstrapApp(): Promise<void> {
  await app.whenReady();

  const resDir = resourcesDir();
  // Packaged builds ship the platform binaries under Resources/bin. In a source checkout macOS
  // keeps its fetched sing-box slices in resources/bin-darwin (Windows uses resources/bin).
  const binDir = !app.isPackaged && process.platform === 'darwin' ? path.join(resDir, 'bin-darwin') : path.join(resDir, 'bin');
  const iconsDir = path.join(resDir, 'icons');
  const dataDir = app.getPath('userData');
  migrateLegacyUserData(dataDir);
  migrateLegacyProxyMarker(dataDir);
  const locale = app.getLocale();

  // ---- app:// protocol serving the built renderer with strict CSP ----
  const rDir = rendererDir();
  protocol.handle('app', async (request) => {
    try {
      const u = new URL(request.url);
      let p = decodeURIComponent(u.pathname);
      if (p === '/' || p === '') p = '/index.html';
      const resolved = path.normalize(path.join(rDir, p));
      if (!resolved.startsWith(rDir)) return new Response('forbidden', { status: 403 });
      if (!fs.existsSync(resolved)) return new Response('not found', { status: 404 });
      const res = await net.fetch(pathToFileURL(resolved).toString());
      const headers = new Headers(res.headers);
      if (resolved.endsWith('.html')) {
        headers.set(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'",
        );
      }
      return new Response(res.body, { status: res.status, headers });
    } catch (e) {
      return new Response(String(e), { status: 500 });
    }
  });

  // ---- controller ----
  controller = new AppController({
    dataDir,
    binDir,
    resourcesDir: resDir,
    systemLocale: locale,
    appVersion: app.getVersion(),
    pickSavePath: async (defaultName) => {
      const opts: Electron.SaveDialogOptions = {
        title: 'Dizo',
        defaultPath: path.join(app.getPath('documents'), defaultName),
        filters: [{ name: 'JSON', extensions: ['json'] }],
      };
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    listAppChoices: listProcessChoices,
    pickExecutable: pickExecutableChoice,
    pickOpenPath: async () => {
      const opts: Electron.OpenDialogOptions = {
        title: 'Dizo',
        properties: ['openFile'],
        filters: [
          { name: 'Все поддерживаемые', extensions: ['json', 'yaml', 'yml', 'txt', 'conf', 'list'] },
          { name: 'Все файлы', extensions: ['*'] },
        ],
      };
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    openExternal: (url) => void shell.openExternal(url),
    // macOS: Node's fetch ignores the system proxy/PAC and can fail in packaged builds while
    // Chromium's network stack works. Try Node fetch first, then Electron's ClientRequest stack
    // (system proxy/PAC/keychain aware, with working manual redirects), then /usr/bin/curl.
    httpFetch:
      process.platform === 'darwin'
        ? async (input, init) => {
            const diag = process.env.DIZO_DIAG === '1';
            let e1: unknown = null;
            let e2: unknown = null;
            if (!(diag && process.env.DIZO_DIAG_SKIP_NODE === '1')) {
              try {
                return await fetch(input, init);
              } catch (e) {
                e1 = e;
              }
            }
            const netInit = withFreshSignal(init);
            if (!(diag && process.env.DIZO_DIAG_SKIP_NET === '1')) {
              try {
                return await netRequestFetch(input, netInit);
              } catch (e) {
                e2 = e;
              }
            }
            const curlInit = withFreshSignal(netInit);
            try {
              return await curlFetch(input, curlInit);
            } catch (e3) {
              const parts: string[] = [];
              if (e1) parts.push(describeError(e1));
              if (e2) parts.push(`net.fetch: ${describeError(e2)}`);
              parts.push(`curl: ${describeError(e3)}`);
              throw new Error(parts.join('; '));
            }
          }
        : undefined,
    setAutoStart: (on) => {
      if (process.platform === 'darwin') {
        app.setLoginItemSettings({ openAtLogin: on });
        return;
      }
      const opts = app.isPackaged ? { openAtLogin: on, args: AUTO_ARGS } : { openAtLogin: on, path: process.execPath, args: [app.getAppPath(), ...AUTO_ARGS] };
      app.setLoginItemSettings(opts);
    },
    isElevated: () => isElevated(),
    canElevate: () => app.isPackaged && process.platform === 'win32',
    quitApp: () => {
      isQuitting = true;
      app.quit();
    },
  });
  currentSettings = controller.store.dataRef.settings;

  // ---- IPC ----
  ipcMain.handle('dizo:bootstrap', () => controller!.getBootstrap());
  ipcMain.handle('dizo:clipboard-read', () => clipboard.readText());
  ipcMain.handle('dizo:command', async (_e, cmd: RendererCommand) => {
    // E2E-only hook: lets the automated suite exercise the real tray "Quit" path.
    if (process.env.DIZO_E2E === '1' && (cmd as { type?: string } | null)?.type === 'appQuit') {
      isQuitting = true;
      setTimeout(() => app.quit(), 30);
      return { ok: true };
    }
    const res = await controller!.handleCommand(cmd);
    if (!res.ok && res.error === 'tun_needs_admin' && app.isPackaged && process.platform === 'win32') {
      // Ask UAC for the elevated copy; keep this window alive until the elevated instance has
      // actually started, so cancelling the UAC prompt leaves the app usable instead of closing.
      void relaunchElevated().then((ok) => {
        if (ok === null) return; // already waiting for a UAC prompt
        if (ok) {
          isQuitting = true;
          setTimeout(() => app.quit(), 300);
          return;
        }
        const opts = {
          type: 'info' as const,
          title: 'Dizo',
          message: tl('Для режима TUN нужны права администратора', 'Administrator rights are required for TUN mode'),
        };
        if (win && !win.isDestroyed()) void dialog.showMessageBox(win, opts);
        else void dialog.showMessageBox(opts);
      });
    }
    return res;
  });

  // ---- controller → renderer events ----
  const send = (channel: string, payload: unknown) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  controller.on('snapshot', (s: TunnelSnapshot) => {
    send('dizo:snapshot', s);
    updateTrayIcon(iconsDir);
  });
  controller.on('ping', (p) => {
    send('dizo:ping', p);
  });
  controller.on('traffic', (t) => send('dizo:traffic', t));
  controller.on('data', (d: { settings: AppSettings }) => {
    currentSettings = d.settings;
    send('dizo:data', d);
    updateTrayIcon(iconsDir);
  });
  controller.on('progress', (p) => send('dizo:progress', p));
  controller.on('windowTheme', (theme: 'dark' | 'light') => applyWindowTheme(theme));

  // ---- window ----
  installTrayMenuGuard(binDir);
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    try {
      const dockIcon = path.join(iconsDir, 'icon.png');
      if (fs.existsSync(dockIcon)) app.dock.setIcon(dockIcon);
    } catch {
      /* ignore */
    }
  }
  createWindow(iconsDir);
  createTray(iconsDir);

  // ---- power events ----
  powerMonitor.on('suspend', () => controller?.network.pause());
  powerMonitor.on('lock-screen', () => controller?.network.pause());
  powerMonitor.on('resume', () => {
    controller?.network.resume(2200);
  });
  powerMonitor.on('unlock-screen', () => controller?.network.resume(1500));
  nativeTheme.on('updated', () => updateTrayIcon(iconsDir));

  controller.start();

  // A tiny always-on tooltip updater keeps the tray clock fresh while connected.
  trayTipTimer = setInterval(() => {
    if (!tray || !controller) return;
    const s = controller.engine.getSnapshot();
    if (!trayTipTimer) return;
    let tip = 'Dizo';
    if (s.phase === 'connected' || s.phase === 'degraded' || s.phase === 'switching') {
      tip = `Dizo · ${phaseLabelRu(s)} · ${fmtTimer(sessionElapsed(s))}`;
    } else if (s.phase !== 'disconnected') {
      tip = `Dizo · ${phaseLabelRu(s)}`;
    }
    try {
      if (tip !== trayTipLast) {
        tray.setToolTip(tip);
        trayTipLast = tip;
      }
    } catch {
      /* ignore */
    }
  }, 1000);

  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('window-all-closed', () => {
    // Tray app: keep running.
  });
  app.on('before-quit', (e) => {
    isQuitting = true;
    if (shuttingDown) return;
    e.preventDefault();
    shuttingDown = true;
    if (trayTipTimer) clearInterval(trayTipTimer);
    const done = () => {
      try {
        tray?.destroy();
      } catch {
        /* ignore */
      }
      app.exit(0);
    };
    const ctrl = controller;
    if (!ctrl) return done();
    Promise.race([ctrl.shutdown(), new Promise((r) => setTimeout(r, 4000))]).then(done, done);
  });
}

function applyWindowTheme(theme: 'dark' | 'light'): void {
  if (!win || win.isDestroyed()) return;
  try {
    if (process.platform !== 'darwin') {
      win.setTitleBarOverlay({
        color: theme === 'dark' ? '#000000' : '#ffffff',
        symbolColor: theme === 'dark' ? '#f5f5f7' : '#111113',
        height: 38,
      });
    }
    win.setBackgroundColor(theme === 'dark' ? '#000000' : '#ffffff');
  } catch {
    /* ignore */
  }
}

/** macOS needs an application menu for Cmd+C/V/A/Q and window shortcuts even with a hidden title bar. */
function installMacMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(iconsDir: string): void {
  const isMac = process.platform === 'darwin';
  const startMinimized =
    process.argv.includes('--minimized') ||
    process.argv.includes('--autostart') ||
    (isMac && app.getLoginItemSettings().wasOpenedAtLogin === true);
  win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 420,
    minHeight: 520,
    show: false,
    backgroundColor: '#000000',
    title: 'Dizo',
    ...(isMac ? {} : { icon: path.join(iconsDir, 'icon.ico') }),
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 10 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#000000', symbolColor: '#f5f5f7', height: 38 } }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (isMac) installMacMenu();
  else Menu.setApplicationMenu(null);
  // Desktop layout opens at a larger base scale (1120×760 window → 933×633 CSS px, like 120% zoom).
  win.webContents.setZoomFactor(1.2);
  win.webContents.on('did-finish-load', () => {
    try {
      win?.webContents.setZoomFactor(1.2);
    } catch {
      /* window may be gone */
    }
  });
  win.once('ready-to-show', () => {
    if (!startMinimized) win?.show();
  });
  win.on('close', (e) => {
    if (isQuitting) return;
    const closeToTray = controller?.store.dataRef.settings.closeToTray !== false;
    if (closeToTray) {
      e.preventDefault();
      win?.hide();
    } else {
      // Closing the window means quitting; otherwise the tray would keep an app with no window.
      isQuitting = true;
      app.quit();
    }
  });
  win.on('session-end', () => {
    // Windows logoff/shutdown: restore the system proxy synchronously.
    try {
      controller?.core.restoreProxyNow();
    } catch {
      /* ignore */
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://dizo/')) e.preventDefault();
  });
  void win.loadURL('app://dizo/index.html');
  win.on('closed', () => {
    win = null;
  });
}

function showWindow(): void {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ------------------------------------------------------------------ tray

function trayIconAsset(iconsDir: string, icoName: string): string {
  // macOS tray/status icons must be PNG; Windows uses the multi-size ICO files.
  const name = process.platform === 'darwin' ? icoName.replace(/\.ico$/i, '.png') : icoName;
  return path.join(iconsDir, name);
}

function loadTrayImage(file: string): Electron.NativeImage {
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty() || process.platform !== 'darwin') return img;
  // AppKit menu-bar icons are ~18pt; the PNG masters are 32px, so resize down smoothly.
  return img.resize({ width: 18, height: 18, quality: 'best' });
}

function trayIconPath(iconsDir: string): string {
  const phase = controller?.engine.getSnapshot().phase ?? 'disconnected';
  const accent = currentSettings?.accentColor ?? 'green';
  const darkTaskbar = nativeTheme.shouldUseDarkColors;
  const primary = trayIconAsset(iconsDir, trayIconName(phase, accent, darkTaskbar));
  if (fs.existsSync(primary)) return primary;
  return trayIconAsset(iconsDir, darkTaskbar ? 'tray-light.ico' : 'tray-dark.ico');
}

function updateTrayIcon(iconsDir: string): void {
  if (!tray || tray.isDestroyed()) return;
  try {
    const p = trayIconPath(iconsDir);
    if (p === trayIconKey) return;
    const img = loadTrayImage(p);
    if (img.isEmpty()) return;
    tray.setImage(img);
    trayIconKey = p;
  } catch {
    /* ignore */
  }
}

function createTray(iconsDir: string): void {
  try {
    const iconPath = trayIconPath(iconsDir);
    const img = loadTrayImage(iconPath);
    tray = new Tray(img.isEmpty() ? loadTrayImage(trayIconAsset(iconsDir, 'tray-light.ico')) : img);
    trayIconKey = img.isEmpty() ? '' : iconPath;
    tray.setToolTip('Dizo');
    trayTipLast = 'Dizo';
    tray.on('click', () => {
      if (win && win.isVisible() && !win.isMinimized()) win.hide();
      else showWindow();
    });
    tray.on('double-click', () => showWindow());
    // The menu is built and popped manually on right-click instead of tray.setContextMenu():
    // MyDockFinder sends two right-click notifications (~110 ms apart); swallowing the repeat at
    // the same point keeps the menu from being torn down and re-created. The native guard addon
    // keeps the popup where it was created instead of letting the shell move it.
    tray.on('right-click', () => {
      if (!tray || tray.isDestroyed() || !controller) return;
      const now = Date.now();
      const pt = screen.getCursorScreenPoint();
      if (now - lastTrayMenuAt < 450 && Math.abs(pt.x - lastTrayMenuPoint.x) <= 32 && Math.abs(pt.y - lastTrayMenuPoint.y) <= 32) return;
      lastTrayMenuAt = now;
      lastTrayMenuPoint = pt;
      // Keep the Menu object alive while the native popup runs.
      trayMenuRef = buildTrayMenu(controller.engine.getSnapshot());
      tray.popUpContextMenu(trayMenuRef);
    });
  } catch (e) {
    console.error('tray creation failed', e);
  }
}

function buildTrayMenu(s: TunnelSnapshot): Menu {
  const ctrl = controller!;
  const active = ['connecting', 'connected', 'degraded', 'switching', 'reconnecting', 'waiting-network'].includes(s.phase);
  const statusLabel = s.phase === 'connected' || s.phase === 'degraded' || s.phase === 'switching' ? `${phaseLabelRu(s)} · ${fmtTimer(sessionElapsed(s))}` : phaseLabelRu(s);

  const recent = [...ctrl.store.dataRef.servers]
    .filter((x) => !x.hidden)
    .sort((a, b) => (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1))
    .slice(0, 3);

  const template: Electron.MenuItemConstructorOptions[] = [
    { label: `Dizo — ${statusLabel}`, enabled: false },
    { type: 'separator' },
    {
      label: active ? tl('Отключить', 'Disconnect') : tl('Подключить', 'Connect'),
      click: () => void ctrl.engine.toggle(),
    },
    ...(recent.length
      ? ([
          { type: 'separator' as const },
          {
            label: tl('Серверы', 'Servers'),
            submenu: recent.map((srv) => ({
              label: `${srv.name}${srv.lastDelayMs != null ? ` · ${Math.round(srv.lastDelayMs)} ms` : ''}`,
              type: 'radio' as const,
              checked: srv.id === s.serverId,
              click: () => {
                if (active) void ctrl.engine.selectServer(srv.id);
                else void ctrl.handleCommand({ type: 'selectServer', serverId: srv.id });
              },
            })),
          },
        ] satisfies Electron.MenuItemConstructorOptions[])
      : []),
    { type: 'separator' },
    { label: tl('Открыть Dizo', 'Open Dizo'), click: () => showWindow() },
    {
      label: tl('Выход', 'Quit'),
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ];
  return Menu.buildFromTemplate(template);
}

let elevating = false;

/**
 * Packaged Windows only: release our single-instance lock, ask UAC to start the elevated copy and
 * wait for the UAC/launch outcome. Resolves true when the elevated instance started (caller quits),
 * false when the prompt was cancelled/failed (caller stays open and reports it), null when another
 * elevation request is already in flight.
 */
async function relaunchElevated(): Promise<boolean | null> {
  if (elevating) return null;
  elevating = true;
  try {
    const exe = process.execPath;
    try {
      app.releaseSingleInstanceLock();
    } catch {
      /* ignore */
    }
    const ps =
      `try { Start-Process -FilePath "${exe}" -ArgumentList '--elevated' -Verb RunAs -ErrorAction Stop; exit 0 } catch { exit 1 }`;
    const code = await new Promise<number>((resolve) => {
      try {
        const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true, stdio: 'ignore' });
        child.once('exit', (c) => resolve(c ?? 1));
        child.once('error', () => resolve(1));
      } catch {
        resolve(1);
      }
    });
    if (code === 0) return true;
    // Cancelled or failed: keep running as the primary instance again.
    try {
      app.requestSingleInstanceLock();
    } catch {
      /* ignore */
    }
    return false;
  } finally {
    elevating = false;
  }
}

