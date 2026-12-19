// Windows kill switch: while a TUN tunnel is running, block non-tunnel outbound traffic with
// Windows Firewall (default outbound Block + explicit allow rules for the core, the TUN adapter,
// LAN, loopback and DHCP). The previous firewall profiles are saved to a marker before any change
// so a crash/force-kill can be recovered on the next app start or when the user disables the option.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const RULE_GROUP = 'Detent Kill Switch';

export interface KillSwitchMarker {
  active: true;
  profiles: Record<string, string>;
  pid: number;
}

function markerPath(dataDir: string): string {
  return path.join(dataDir, 'killswitch.json');
}

function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

function runPs(script: string, timeout = 20000): { ok: boolean; out: string; err: string } {
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout,
    });
    return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr ?? '').trim() };
  } catch (e) {
    return { ok: false, out: '', err: e instanceof Error ? e.message : String(e) };
  }
}

function snapshotProfiles(): Record<string, string> | null {
  const r = runPs('Get-NetFirewallProfile | ForEach-Object { $_.Name + "=" + $_.DefaultOutboundAction }', 10000);
  if (!r.ok) return null;
  const out: Record<string, string> = {};
  for (const line of r.out.split(/\r?\n/)) {
    const m = line.trim().match(/^(Domain|Private|Public)=(Allow|Block|NotConfigured)$/i);
    if (m) out[m[1]] = m[2];
  }
  return Object.keys(out).length ? out : null;
}

function restoreScript(profiles: Record<string, string>): string {
  const fixes = Object.entries(profiles)
    .map(([name, action]) => `Set-NetFirewallProfile -Profile ${name} -DefaultOutboundAction ${action}`)
    .join('; ');
  return (
    `$ErrorActionPreference='SilentlyContinue'; ` +
    `Get-NetFirewallRule -Group ${psQuote(RULE_GROUP)} | Remove-NetFirewallRule; ` +
    `${fixes}; exit 0`
  );
}

export function readKillSwitchMarker(dataDir: string): KillSwitchMarker | null {
  try {
    const j = JSON.parse(fs.readFileSync(markerPath(dataDir), 'utf8')) as Partial<KillSwitchMarker>;
    if (j && j.active === true && j.profiles && typeof j.profiles === 'object') {
      return { active: true, profiles: j.profiles as Record<string, string>, pid: typeof j.pid === 'number' ? j.pid : 0 };
    }
  } catch {
    /* absent or corrupt */
  }
  return null;
}

/** Remove all kill-switch firewall rules and restore the saved outbound defaults. */
export function restoreKillSwitch(dataDir: string): { ok: boolean; error?: string } {
  if (process.platform !== 'win32') return { ok: true };
  const marker = readKillSwitchMarker(dataDir);
  const profiles = marker?.profiles ?? { Domain: 'Allow', Private: 'Allow', Public: 'Allow' };
  const r = runPs(restoreScript(profiles));
  try {
    fs.unlinkSync(markerPath(dataDir));
  } catch {
    /* already gone */
  }
  return r.ok ? { ok: true } : { ok: false, error: r.err || 'restore failed' };
}

/** Startup recovery: if a previous run left the firewall locked, restore it before doing anything. */
export function recoverKillSwitch(dataDir: string): boolean {
  if (process.platform !== 'win32') return false;
  if (!fs.existsSync(markerPath(dataDir))) return false;
  restoreKillSwitch(dataDir);
  return true;
}

/**
 * Enable the kill switch for a running TUN core. Safe to call repeatedly: an existing marker keeps
 * the original firewall snapshot. If any rule fails, the firewall is rolled back and left untouched.
 */
export function applyKillSwitch(dataDir: string, coreExePath: string): { ok: boolean; error?: string } {
  if (process.platform !== 'win32') return { ok: true };
  let marker = readKillSwitchMarker(dataDir);
  let createdMarker = false;
  if (!marker) {
    const profiles = snapshotProfiles();
    if (!profiles) return { ok: false, error: 'cannot read firewall profiles (administrator rights required?)' };
    marker = { active: true, profiles, pid: process.pid };
    try {
      fs.writeFileSync(markerPath(dataDir), JSON.stringify(marker));
      createdMarker = true;
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  const script =
    `$ErrorActionPreference='Stop'; ` +
    `Get-NetFirewallRule -Group ${psQuote(RULE_GROUP)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue; ` +
    `New-NetFirewallRule -DisplayName 'Detent KS Core' -Group ${psQuote(RULE_GROUP)} -Direction Outbound -Action Allow -Program ${psQuote(coreExePath)} -Profile Any | Out-Null; ` +
    `New-NetFirewallRule -DisplayName 'Detent KS Tun' -Group ${psQuote(RULE_GROUP)} -Direction Outbound -Action Allow -InterfaceAlias 'detent-tun' -Profile Any | Out-Null; ` +
    `New-NetFirewallRule -DisplayName 'Detent KS LAN' -Group ${psQuote(RULE_GROUP)} -Direction Outbound -Action Allow -RemoteAddress '10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','169.254.0.0/16','127.0.0.0/8' -Profile Any | Out-Null; ` +
    `New-NetFirewallRule -DisplayName 'Detent KS LAN6' -Group ${psQuote(RULE_GROUP)} -Direction Outbound -Action Allow -RemoteAddress 'fc00::/7','fe80::/10','::1/128' -Profile Any | Out-Null; ` +
    `New-NetFirewallRule -DisplayName 'Detent KS DHCP' -Group ${psQuote(RULE_GROUP)} -Direction Outbound -Action Allow -Protocol UDP -LocalPort 68 -RemotePort 67 -Profile Any | Out-Null; ` +
    `Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Block`;
  const r = runPs(script, 25000);
  if (!r.ok) {
    // Roll back only what we created; an existing marker means a previous apply already succeeded.
    if (createdMarker) restoreKillSwitch(dataDir);
    else runPs(restoreScript({ ...marker.profiles }));
    return { ok: false, error: r.err || 'firewall rule failed' };
  }
  return { ok: true };
}
