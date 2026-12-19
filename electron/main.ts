// Electron main process: protocol, single instance, window, tray, IPC, power events, lifecycle.
import { app, BrowserWindow, dialog, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, shell, Tray, ipcMain } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AppController } from './controller';
import { trayIconName } from './tray-state';
import type { AppSettings, RendererCommand, TunnelSnapshot } from '../shared/types';

const APP_ID = 'com.detent.app';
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
    dialog.showErrorBox('Detent', `Не удалось запустить приложение:\n${String(e)}`);
    app.quit();
  });
}

function isElevated(): boolean {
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
let trayRebuildCounter = 0;
let trayRefreshTimer: NodeJS.Timeout | null = null;
let trayIconKey = '';
let currentSettings: AppSettings | null = null;

function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../resources');
}

function rendererDir(): string {
  return path.resolve(__dirname, '../renderer');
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

async function bootstrapApp(): Promise<void> {
  await app.whenReady();

  const resDir = resourcesDir();
  const binDir = path.join(resDir, 'bin');
  const iconsDir = path.join(resDir, 'icons');
  const dataDir = app.getPath('userData');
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
        title: 'Detent',
        defaultPath: path.join(app.getPath('documents'), defaultName),
        filters: [{ name: 'JSON', extensions: ['json'] }],
      };
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    pickOpenPath: async () => {
      const opts: Electron.OpenDialogOptions = {
        title: 'Detent',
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
    setAutoStart: (on) => {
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
  ipcMain.handle('detent:bootstrap', () => controller!.getBootstrap());
  ipcMain.handle('detent:command', async (_e, cmd: RendererCommand) => {
    // E2E-only hook: lets the automated suite exercise the real tray "Quit" path.
    if (process.env.DETENT_E2E === '1' && (cmd as { type?: string } | null)?.type === 'appQuit') {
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
          title: 'Detent',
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
    send('detent:snapshot', s);
    updateTrayIcon(iconsDir);
    scheduleTrayRefresh(s);
  });
  controller.on('ping', (p) => {
    send('detent:ping', p);
    scheduleTrayRefresh(controller!.engine.getSnapshot());
  });
  controller.on('traffic', (t) => send('detent:traffic', t));
  controller.on('data', (d: { settings: AppSettings }) => {
    currentSettings = d.settings;
    send('detent:data', d);
    updateTrayIcon(iconsDir);
    scheduleTrayRefresh(controller!.engine.getSnapshot(), true);
  });
  controller.on('progress', (p) => send('detent:progress', p));
  controller.on('windowTheme', (theme: 'dark' | 'light') => applyWindowTheme(theme));

  // ---- window ----
  createWindow(iconsDir);
  createTray(iconsDir);

  // ---- power events ----
  powerMonitor.on('suspend', () => controller?.network.pause());
  powerMonitor.on('lock-screen', () => controller?.network.pause());
  powerMonitor.on('resume', () => {
    controller?.network.resume(2200);
    scheduleTrayRefresh(controller!.engine.getSnapshot(), true);
  });
  powerMonitor.on('unlock-screen', () => controller?.network.resume(1500));
  nativeTheme.on('updated', () => updateTrayIcon(iconsDir));

  controller.start();

  // A tiny always-on tooltip updater keeps the tray clock fresh while connected.
  trayTipTimer = setInterval(() => {
    if (!tray || !controller) return;
    const s = controller.engine.getSnapshot();
    if (!trayTipTimer) return;
    let tip = 'Detent';
    if (s.phase === 'connected' || s.phase === 'degraded' || s.phase === 'switching') {
      tip = `Detent · ${phaseLabelRu(s)} · ${fmtTimer(sessionElapsed(s))}`;
    } else if (s.phase !== 'disconnected') {
      tip = `Detent · ${phaseLabelRu(s)}`;
    }
    try {
      tray.setToolTip(tip);
    } catch {
      /* ignore */
    }
    trayRebuildCounter++;
    if (trayRebuildCounter >= 15 && (s.phase === 'connected' || s.phase === 'degraded')) {
      trayRebuildCounter = 0;
      refreshTrayMenu(s);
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
    win.setTitleBarOverlay({
      color: theme === 'dark' ? '#000000' : '#ffffff',
      symbolColor: theme === 'dark' ? '#f5f5f7' : '#111113',
      height: 38,
    });
    win.setBackgroundColor(theme === 'dark' ? '#000000' : '#ffffff');
  } catch {
    /* ignore */
  }
}

function createWindow(iconsDir: string): void {
  const startMinimized = process.argv.includes('--minimized') || process.argv.includes('--autostart');
  win = new BrowserWindow({
    width: 380,
    height: 740,
    minWidth: 360,
    minHeight: 620,
    show: false,
    backgroundColor: '#000000',
    title: 'Detent',
    icon: path.join(iconsDir, 'icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#000000', symbolColor: '#f5f5f7', height: 38 },
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);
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
    if (!url.startsWith('app://detent/')) e.preventDefault();
  });
  void win.loadURL('app://detent/index.html');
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

function trayIconPath(iconsDir: string): string {
  const phase = controller?.engine.getSnapshot().phase ?? 'disconnected';
  const accent = currentSettings?.accentColor ?? 'green';
  const darkTaskbar = nativeTheme.shouldUseDarkColors;
  const primary = path.join(iconsDir, trayIconName(phase, accent, darkTaskbar));
  if (fs.existsSync(primary)) return primary;
  return path.join(iconsDir, darkTaskbar ? 'tray-light.ico' : 'tray-dark.ico');
}

function updateTrayIcon(iconsDir: string): void {
  if (!tray || tray.isDestroyed()) return;
  try {
    const p = trayIconPath(iconsDir);
    if (p === trayIconKey) return;
    const img = nativeImage.createFromPath(p);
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
    const img = nativeImage.createFromPath(iconPath);
    tray = new Tray(img.isEmpty() ? path.join(iconsDir, 'tray-light.ico') : img);
    trayIconKey = img.isEmpty() ? '' : iconPath;
    tray.setToolTip('Detent');
    tray.on('click', () => {
      if (win && win.isVisible() && !win.isMinimized()) win.hide();
      else showWindow();
    });
    tray.on('double-click', () => showWindow());
    refreshTrayMenu(controller!.engine.getSnapshot());
  } catch (e) {
    console.error('tray creation failed', e);
  }
}

function scheduleTrayRefresh(_s: TunnelSnapshot, force = false): void {
  if (!tray || tray.isDestroyed() || !controller) return;
  if (force) {
    if (trayRefreshTimer) {
      clearTimeout(trayRefreshTimer);
      trayRefreshTimer = null;
    }
    refreshTrayMenu(controller.engine.getSnapshot());
    return;
  }
  if (trayRefreshTimer) return; // coalesce bursts
  trayRefreshTimer = setTimeout(() => {
    trayRefreshTimer = null;
    if (controller && tray && !tray.isDestroyed()) refreshTrayMenu(controller.engine.getSnapshot());
  }, 120);
}

function refreshTrayMenu(s: TunnelSnapshot): void {
  if (!tray || tray.isDestroyed() || !controller) return;
  const ctrl = controller;
  const active = ['connecting', 'connected', 'degraded', 'switching', 'reconnecting', 'waiting-network'].includes(s.phase);
  const statusLabel = s.phase === 'connected' || s.phase === 'degraded' || s.phase === 'switching' ? `${phaseLabelRu(s)} · ${fmtTimer(sessionElapsed(s))}` : phaseLabelRu(s);

  const recent = [...ctrl.store.dataRef.servers]
    .filter((x) => !x.hidden)
    .sort((a, b) => (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1))
    .slice(0, 3);

  const template: Electron.MenuItemConstructorOptions[] = [
    { label: `Detent — ${statusLabel}`, enabled: false },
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
    { label: tl('Открыть Detent', 'Open Detent'), click: () => showWindow() },
    {
      label: tl('Выход', 'Quit'),
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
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

