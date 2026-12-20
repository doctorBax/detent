// macOS system proxy via `networksetup`.
// Snapshots HTTP/HTTPS/SOCKS/PAC/bypass settings of every enabled network service, points them at
// the local sing-box mixed inbound (127.0.0.1:<port>) and restores the exact previous state on
// disconnect/quit. Changing network services may require administrator rights; we first try the
// direct call and, only if macOS refuses it, run the same batch through one Authorization prompt.
import { spawnSync } from 'node:child_process';

const NETWORKSETUP = '/usr/sbin/networksetup';
const OSASCRIPT = '/usr/bin/osascript';

export interface MacProxyValue {
  enabled: boolean;
  server: string;
  port: number;
}

export interface MacAutoProxyValue {
  enabled: boolean;
  url: string;
}

export interface MacServiceState {
  name: string;
  web: MacProxyValue;
  secure: MacProxyValue;
  socks: MacProxyValue;
  auto: MacAutoProxyValue;
  bypass: string[];
}

export interface MacProxySnapshot {
  platform: 'darwin';
  services: MacServiceState[];
}

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runNet(args: string[], timeout = 15000): CmdResult {
  const r = spawnSync(NETWORKSETUP, args, { encoding: 'utf8', timeout });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function runBatchAdmin(commands: string[][]): void {
  const script = commands.map((c) => c.map(shellQuote).join(' ')).join('; ');
  const asText = script.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const r = spawnSync(OSASCRIPT, ['-e', `do shell script "${asText}" with administrator privileges`], {
    encoding: 'utf8',
    timeout: 180000,
  });
  if (r.status !== 0) {
    const msg = `${r.stderr ?? ''}${r.stdout ?? ''}`.trim() || `administrator authorization failed (${r.status})`;
    throw new Error(msg);
  }
}

/** Run networksetup mutations directly; fall back to a single admin prompt if macOS requires root. */
function runBatch(commands: string[][]): void {
  if (!commands.length) return;
  let firstError = '';
  for (const c of commands) {
    const r = runNet(c);
    if (r.status !== 0) {
      firstError = `${r.stderr || r.stdout || `exit ${r.status}`}`.trim();
      break;
    }
  }
  if (!firstError) return;
  // The direct runs that failed were rejected before changing anything; the admin run is idempotent.
  try {
    runBatchAdmin(commands);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(firstError ? `${msg}` : msg);
  }
}

export function listEnabledServices(): string[] {
  const r = runNet(['-listallnetworkservices']);
  if (r.status !== 0) throw new Error(`networksetup failed: ${(r.stderr || r.stdout || '').trim() || r.status}`);
  const lines = r.stdout.split(/\r?\n/);
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^An asterisk/i.test(line)) continue;
    // A leading '*' marks a disabled network service.
    if (line.startsWith('*')) continue;
    out.push(line);
  }
  return out;
}

/** macOS networksetup prints `Enabled: Yes|No`; older docs/other tools sometimes use 1/0. */
function parseEnabled(v: string | undefined): boolean {
  const s = (v ?? '').trim().toLowerCase();
  return s === 'yes' || s === 'true' || s === '1' || s === 'on';
}

export function parseNetworksetupProxy(out: string): MacProxyValue {
  const fields: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    fields[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return {
    enabled: parseEnabled(fields.enabled),
    server: fields.server ?? '',
    port: parseInt(fields.port ?? '0', 10) || 0,
  };
}

export function parseNetworksetupAutoProxy(out: string): MacAutoProxyValue {
  const fields: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    fields[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  const url = fields.url === '(null)' ? '' : (fields.url ?? '');
  return { enabled: parseEnabled(fields.enabled), url };
}

export function parseNetworksetupBypass(out: string): string[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^There aren't any bypass domains/i.test(l));
}

function getProxy(service: string, kind: '-getwebproxy' | '-getsecurewebproxy' | '-getsocksfirewallproxy'): MacProxyValue {
  return parseNetworksetupProxy(runNet([kind, service]).stdout);
}

export function snapshotProxyMac(): MacProxySnapshot {
  const services = listEnabledServices().map((name): MacServiceState => ({
    name,
    web: getProxy(name, '-getwebproxy'),
    secure: getProxy(name, '-getsecurewebproxy'),
    socks: getProxy(name, '-getsocksfirewallproxy'),
    auto: parseNetworksetupAutoProxy(runNet(['-getautoproxyurl', name]).stdout),
    bypass: parseNetworksetupBypass(runNet(['-getproxybypassdomains', name]).stdout),
  }));
  return { platform: 'darwin', services };
}

const BYPASS_DURING_TUNNEL = ['localhost', '127.0.0.1', '*.local', '169.254.0.0/16'];

export function enableProxyMac(port: number): { snap: MacProxySnapshot; hostPort: string } {
  const hostPort = `127.0.0.1:${port}`;
  const snap = snapshotProxyMac();
  if (!snap.services.length) throw new Error('no enabled network services found');
  const commands: string[][] = [];
  for (const s of snap.services) {
    commands.push(
      ['-setwebproxy', s.name, '127.0.0.1', String(port)],
      ['-setsecurewebproxy', s.name, '127.0.0.1', String(port)],
      ['-setsocksfirewallproxy', s.name, '127.0.0.1', String(port)],
      ['-setwebproxystate', s.name, 'on'],
      ['-setsecurewebproxystate', s.name, 'on'],
      ['-setsocksfirewallproxystate', s.name, 'on'],
      ['-setautoproxystate', s.name, 'off'],
      ['-setproxybypassdomains', s.name, ...BYPASS_DURING_TUNNEL],
    );
  }
  try {
    runBatch(commands);
  } catch (e) {
    try {
      restoreProxyMac(snap);
    } catch {
      /* best effort */
    }
    throw e;
  }
  return { snap, hostPort };
}

export function restoreProxyMac(snap: MacProxySnapshot): void {
  const commands: string[][] = [];
  for (const s of snap.services ?? []) {
    const apply = (kind: 'web' | 'secure' | 'socks', setCmd: string, stateCmd: string) => {
      const v = s[kind];
      if (v.enabled && v.server) {
        commands.push([setCmd, s.name, v.server, String(v.port || 0)], [stateCmd, s.name, 'on']);
      } else {
        commands.push([stateCmd, s.name, 'off']);
      }
    };
    apply('web', '-setwebproxy', '-setwebproxystate');
    apply('secure', '-setsecurewebproxy', '-setsecurewebproxystate');
    apply('socks', '-setsocksfirewallproxy', '-setsocksfirewallproxystate');
    if (s.auto.url) {
      commands.push(['-setautoproxyurl', s.name, s.auto.url], ['-setautoproxystate', s.name, s.auto.enabled ? 'on' : 'off']);
    } else {
      commands.push(['-setautoproxystate', s.name, 'off']);
    }
    if (s.bypass.length) commands.push(['-setproxybypassdomains', s.name, ...s.bypass]);
    else commands.push(['-setproxybypassdomains', s.name, 'Empty']);
  }
  runBatch(commands);
}

export function isProxyPointingAtMac(hostPort: string): boolean {
  const idx = hostPort.lastIndexOf(':');
  if (idx <= 0) return false;
  const host = hostPort.slice(0, idx);
  const port = parseInt(hostPort.slice(idx + 1), 10);
  if (!Number.isFinite(port)) return false;
  let services: string[] = [];
  try {
    services = listEnabledServices();
  } catch {
    return false;
  }
  for (const name of services) {
    for (const kind of ['-getwebproxy', '-getsecurewebproxy', '-getsocksfirewallproxy'] as const) {
      const p = getProxy(name, kind);
      if (p.enabled && p.server === host && p.port === port) return true;
    }
  }
  return false;
}
