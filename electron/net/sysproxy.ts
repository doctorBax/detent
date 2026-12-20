// System proxy facade: Windows (HKCU Internet Settings) and macOS (`networksetup`).
// Windows registry contract:
//   ProxyEnable=1 is mandatory; ProxyServer=127.0.0.1:<port>; ProxyOverride bypasses local names;
//   AutoConfigURL (PAC) wins over the manual proxy in Chromium, so it is snapshotted and removed while active.
// After writing, WinINET must be notified (InternetSetOptionW 39 + 37) — done by the bundled notify-wininet.exe.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {
  enableProxyMac,
  isProxyPointingAtMac,
  restoreProxyMac,
  snapshotProxyMac,
  type MacProxySnapshot,
} from './sysproxy-mac';

const REG = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const NAMES = ['ProxyEnable', 'ProxyServer', 'ProxyOverride', 'AutoConfigURL'] as const;
type Name = (typeof NAMES)[number];
export type RegVal = { type: 'REG_DWORD' | 'REG_SZ'; data: string };
export type WinProxySnapshot = Record<Name, RegVal | null>;
export type ProxySnapshot = WinProxySnapshot | MacProxySnapshot;
export const PROXY_OVERRIDE = '<local>;localhost;127.0.0.1;::1';

function isMacSnapshot(snap: ProxySnapshot | null | undefined): snap is MacProxySnapshot {
  return !!snap && (snap as { platform?: unknown }).platform === 'darwin';
}

const isMac = () => process.platform === 'darwin';

export function notifyExePath(binDir: string): string {
  return path.join(binDir, 'notify-wininet.exe');
}

function query(name: Name): RegVal | null {
  const r = spawnSync(REG, ['query', KEY, '/v', name], { encoding: 'latin1', windowsHide: true });
  if (r.status !== 0) return null;
  const m = (r.stdout ?? '').match(new RegExp(`^\\s*${name}\\s+(REG_\\w+)\\s+(.*)$`, 'm'));
  return m ? { type: m[1] as RegVal['type'], data: m[2].trim() } : null;
}

function add(name: Name, type: RegVal['type'], data: string): void {
  const r = spawnSync(REG, ['add', KEY, '/v', name, '/t', type, '/d', data, '/f'], { encoding: 'latin1', windowsHide: true });
  if (r.status !== 0) throw new Error(`reg add ${name} failed (${r.status}): ${r.stderr}`);
}

function del(name: Name): void {
  spawnSync(REG, ['delete', KEY, '/v', name, '/f'], { encoding: 'latin1', windowsHide: true });
}

function notify(binDir: string): void {
  const exe = notifyExePath(binDir);
  if (fs.existsSync(exe)) {
    const r = spawnSync(exe, [], { windowsHide: true, timeout: 5000 });
    if (r.status !== 0) throw new Error(`wininet notify failed (${r.status})`);
    return;
  }
  // Fallback: PowerShell Add-Type (slow ~0.9s cold, but works without the helper binary).
  const ps = [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class W{[DllImport("wininet.dll",SetLastError=true,CharSet=CharSet.Unicode)]public static extern bool InternetSetOptionW(IntPtr h,int o,IntPtr b,int l);}';[W]::InternetSetOptionW([IntPtr]::Zero,39,[IntPtr]::Zero,0)|Out-Null;[W]::InternetSetOptionW([IntPtr]::Zero,37,[IntPtr]::Zero,0)|Out-Null`,
  ];
  spawnSync('powershell.exe', ps, { windowsHide: true, timeout: 15000 });
}

export function snapshotProxy(): ProxySnapshot {
  if (isMac()) return snapshotProxyMac();
  return Object.fromEntries(NAMES.map((n) => [n, query(n)])) as WinProxySnapshot;
}

/** Exact restore including absent values. */
export function restoreProxy(snap: ProxySnapshot, binDir: string): void {
  if (isMacSnapshot(snap)) {
    restoreProxyMac(snap);
    return;
  }
  const win = snap as WinProxySnapshot;
  for (const n of NAMES) {
    const v = win[n];
    if (v) add(n, v.type, v.data);
    else del(n);
  }
  notify(binDir);
}

export interface ActiveProxyMarker {
  active: true;
  hostPort: string;
  snap: ProxySnapshot;
  pid: number;
}

/**
 * Enable the manual proxy pointing at 127.0.0.1:<port>. Returns the previous state snapshot
 * which the caller MUST persist (crash safety) and pass to restoreProxy on disconnect/quit.
 */
export function enableProxy(port: number, binDir: string): { snap: ProxySnapshot; hostPort: string } {
  if (isMac()) return enableProxyMac(port);
  const hostPort = `127.0.0.1:${port}`;
  const snap = snapshotProxy() as WinProxySnapshot;
  try {
    add('ProxyEnable', 'REG_DWORD', '1');
    add('ProxyServer', 'REG_SZ', hostPort);
    add('ProxyOverride', 'REG_SZ', PROXY_OVERRIDE);
    const pac = query('AutoConfigURL');
    if (pac && pac.data) del('AutoConfigURL');
    notify(binDir);
  } catch (e) {
    // Partial enable (e.g. registry write succeeded, notify or a later write failed): put the
    // user's settings back before reporting the error, so Windows never points at a dead proxy.
    try {
      restoreProxy(snap, binDir);
    } catch {
      /* best effort — the caller logs the original error */
    }
    throw e;
  }
  return { snap, hostPort };
}

export function isProxyPointingAt(hostPort: string): boolean {
  if (isMac()) return isProxyPointingAtMac(hostPort);
  const en = query('ProxyEnable');
  const srv = query('ProxyServer');
  return !!en && en.data === '0x1' && !!srv && srv.data === hostPort;
}

export function writeMarker(markerPath: string, marker: ActiveProxyMarker | null): void {
  try {
    if (marker) {
      fs.mkdirSync(path.dirname(markerPath), { recursive: true });
      fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2));
    } else if (fs.existsSync(markerPath)) {
      fs.unlinkSync(markerPath);
    }
  } catch {
    /* best effort */
  }
}

export function readMarker(markerPath: string): ActiveProxyMarker | null {
  try {
    if (!fs.existsSync(markerPath)) return null;
    const j = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    if (j && j.active === true && j.snap && j.hostPort) return j as ActiveProxyMarker;
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Startup crash recovery: if a marker from a previous run exists and the system proxy still points
 * at our old local port, restore the snapshot. If the user changed proxy settings meanwhile, drop the marker.
 */
export function recoverFromCrash(markerPath: string, binDir: string): boolean {
  const marker = readMarker(markerPath);
  if (!marker) return false;
  if (isProxyPointingAt(marker.hostPort)) {
    try {
      restoreProxy(marker.snap, binDir);
      writeMarker(markerPath, null);
      return true;
    } catch {
      return false;
    }
  }
  writeMarker(markerPath, null);
  return false;
}

export function currentHostname(): string {
  return os.hostname();
}
