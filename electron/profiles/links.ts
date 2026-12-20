// Share-link & config parsers → sing-box outbound objects.
// Formats follow the Chumpy reference spec (research/chumpy-spec.md §2) mapped onto the
// sing-box 1.14.9 outbound schema validated in research/singbox/tests/c-outbounds.json.
import crypto from 'node:crypto';
import YAML from 'yaml';
import { cleanMatcherValue, type ProtocolType, type RouteTarget, type ServerGroup, type SubRouteRule } from '../../shared/types';

export interface ParsedProfile {
  name: string;
  type: ProtocolType;
  server: string;
  port: number;
  outbound: Record<string, unknown>;
  /** Present when the source config is a load-balanced "auto" group. */
  group?: ServerGroup | null;
  linkKey: string;
}

export interface ParseResult {
  profiles: ParsedProfile[];
  errors: string[];
  /** Routing rules shipped by the subscription (Clash `rules:` / sing-box `route`), if any. */
  routing?: SubRouteRule[] | null;
}

class LinkError extends Error {}

const PROXY_TYPES: ProtocolType[] = ['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'tuic', 'wireguard', 'socks', 'http'];

function decodeComponent(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, '%2B'));
  } catch {
    return s;
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function b64decode(input: string, urlSafe = false): string | null {
  let s = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  // also normalise standard-alphabet chars when urlSafe requested (input may be mixed)
  void urlSafe;
  s = s.replace(/[^A-Za-z0-9+/=]/g, '');
  const pad = s.length % 4;
  if (pad === 1) return null;
  if (pad) s += '='.repeat(4 - pad);
  try {
    return Buffer.from(s, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

function tryB64(input: string): string | null {
  const a = b64decode(input, false);
  if (a != null && a.length > 0 && !/[\uFFFD]/.test(a)) return a;
  const b = b64decode(input.replace(/\+/g, '-').replace(/\//g, '_'), true);
  if (b != null && b.length > 0 && !/[\uFFFD]/.test(b)) return b;
  return null;
}

interface UriParts {
  scheme: string;
  userinfo: string;
  host: string;
  port: number;
  path: string;
  query: Record<string, string>;
  fragment: string;
}

function parseUri(raw: string): UriParts {
  let s = raw.trim();
  const hashIdx = s.indexOf('#');
  let fragment = '';
  if (hashIdx >= 0) {
    fragment = safeDecode(s.slice(hashIdx + 1));
    s = s.slice(0, hashIdx);
  }
  const schemeIdx = s.indexOf('://');
  if (schemeIdx < 0) throw new LinkError('not a link');
  const scheme = s.slice(0, schemeIdx).toLowerCase();
  let rest = s.slice(schemeIdx + 3);
  let query: Record<string, string> = {};
  const qIdx = rest.indexOf('?');
  if (qIdx >= 0) {
    const qs = rest.slice(qIdx + 1);
    rest = rest.slice(0, qIdx);
    for (const pair of qs.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const k = eq >= 0 ? pair.slice(0, eq) : pair;
      const v = eq >= 0 ? pair.slice(eq + 1) : '';
      if (k) query[k] = decodeComponent(v);
    }
  }
  let path = '';
  const slashIdx = rest.indexOf('/');
  // authority ends at first '/' - but IPv6 brackets contain no '/', so this is safe
  if (slashIdx >= 0) {
    path = rest.slice(slashIdx);
    rest = rest.slice(0, slashIdx);
  }
  let userinfo = '';
  const atIdx = rest.lastIndexOf('@');
  if (atIdx >= 0) {
    userinfo = safeDecode(rest.slice(0, atIdx));
    rest = rest.slice(atIdx + 1);
  }
  let host = '';
  let port = NaN;
  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close < 0) throw new LinkError('bad ipv6');
    host = rest.slice(1, close);
    const after = rest.slice(close + 1);
    if (after.startsWith(':')) port = parseInt(after.slice(1), 10);
  } else {
    const cIdx = rest.lastIndexOf(':');
    if (cIdx >= 0) {
      host = rest.slice(0, cIdx);
      port = parseInt(rest.slice(cIdx + 1), 10);
    } else {
      host = rest;
    }
  }
  host = safeDecode(host).replace(/^\[|\]$/g, '');
  if (!host) throw new LinkError('missing host');
  return { scheme, userinfo, host, port, path, query, fragment };
}

function defaultPort(scheme: string): number {
  if (scheme === 'hysteria2' || scheme === 'hy2' || scheme === 'tuic') return 443;
  if (scheme === 'https') return 443;
  return NaN;
}

function isTruthyParam(v: string | undefined): boolean {
  return v === '1' || v === 'true';
}

interface TransportParams {
  type?: string;
  host?: string;
  path?: string;
  serviceName?: string;
  mode?: string;
  headerType?: string;
  authority?: string;
}

function buildTransport(p: TransportParams, forceTls: boolean): Record<string, unknown> | undefined {
  const net = (p.type || 'tcp').toLowerCase();
  void forceTls;
  if (net === 'tcp' || net === 'raw' || net === '' || net === 'none') (void 0);
  switch (net) {
    case 'tcp':
    case 'raw':
    case '':
    case 'none':
      return undefined;
    case 'ws':
    case 'websocket': {
      const t: Record<string, unknown> = { type: 'ws', path: p.path || '/' };
      if (p.host) t.headers = { Host: p.host };
      return t;
    }
    case 'grpc': {
      const t: Record<string, unknown> = { type: 'grpc', service_name: p.serviceName || p.path || '' };
      return t;
    }
    case 'http':
    case 'h2': {
      const t: Record<string, unknown> = { type: 'http', path: p.path || '/' };
      if (p.host) t.host = p.host.split(',').map((h) => h.trim()).filter(Boolean);
      return t;
    }
    case 'httpupgrade': {
      const t: Record<string, unknown> = { type: 'httpupgrade', path: p.path || '/' };
      if (p.host) t.host = p.host;
      return t;
    }
    default:
      throw new LinkError(`unsupported transport: ${net}`);
  }
}

function buildTls(q: Record<string, string>, host: string, opts: { defaultTls?: boolean; realityAllowed?: boolean; alpnDefault?: string[] } = {}): Record<string, unknown> | undefined {
  const security = (q.security || (opts.defaultTls ? 'tls' : '')).toLowerCase();
  if (security === 'none' || security === '') return undefined;
  if (security !== 'tls' && security !== 'reality') return undefined;
  const sni = q.sni || q.peer || q.serverName || q.servername || '';
  const insecure = isTruthyParam(q.allowInsecure) || isTruthyParam(q.insecure) || isTruthyParam(q.allow_insecure) || isTruthyParam(q.skipCertVerify);
  const fp = q.fp || q.fingerprint || '';
  const alpn = (q.alpn || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const tls: Record<string, unknown> = { enabled: true };
  if (sni) tls.server_name = sni;
  else if (opts.defaultTls) tls.server_name = host;
  if (insecure) tls.insecure = true;
  if (alpn.length) tls.alpn = alpn;
  else if (opts.alpnDefault) tls.alpn = opts.alpnDefault;
  if (security === 'reality') {
    // REALITY is valid TLS for vless/trojan/vmess alike; never downgrade it to plain TLS.
    void opts.realityAllowed;
    const pbk = q.pbk || q.publicKey || q.public_key || '';
    if (!pbk) throw new LinkError('reality link without public key (pbk)');
    tls.utls = { enabled: true, fingerprint: fp || 'chrome' };
    tls.reality = {
      enabled: true,
      public_key: pbk,
      short_id: q.sid || q.shortId || '',
    };
  } else if (fp) {
    tls.utls = { enabled: true, fingerprint: fp };
  }
  return tls;
}

function transportFromQuery(q: Record<string, string>): TransportParams {
  return {
    type: q.type || 'tcp',
    host: q.host,
    path: q.path,
    serviceName: q.serviceName || q.service_name,
    mode: q.mode,
    headerType: q.headerType,
    authority: q.authority,
  };
}

function makeProfile(name: string, type: ProtocolType, server: string, port: number, outbound: Record<string, unknown>): ParsedProfile {
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) throw new LinkError('invalid server/port');
  return { name: name.trim() || `${type.toUpperCase()} ${server}:${port}`, type, server, port, outbound, linkKey: linkKeyOf(outbound) };
}

export function linkKeyOf(outbound: Record<string, unknown>): string {
  return crypto.createHash('sha1').update(stableStringify(outbound)).digest('hex');
}

/** Stable identity of a profile: group membership replaces the single-outbound key. */
export function profileLinkKey(p: { outbound: Record<string, unknown>; group?: ServerGroup | null }): string {
  if (p.group && Array.isArray(p.group.outbounds) && p.group.outbounds.length > 0) {
    return linkKeyOf({ strategy: p.group.strategy, outbounds: p.group.outbounds });
  }
  return linkKeyOf(p.outbound);
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const obj = v as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

// ---------------------------------------------------------------- per-scheme parsers

/** sing-box only understands `xtls-rprx-vision`; the v2rayN variant `-udp443` must be normalized. */
function normalizeFlow(raw: string): string {
  const f = raw.trim();
  if (f === 'xtls-rprx-vision-udp443') return 'xtls-rprx-vision';
  if (f === 'xtls-rprx-direct' || f === 'xtls-rprx-origin' || f === 'xtls-rprx-splice') return ''; // removed in sing-box
  return f;
}

function parseVless(raw: string): ParsedProfile {
  const u = parseUri(raw);
  if (!u.userinfo) throw new LinkError('vless: missing uuid');
  const q = u.query;
  const port = Number.isFinite(u.port) ? u.port : 443;
  const flow = normalizeFlow(q.flow || '');
  const outbound: Record<string, unknown> = { type: 'vless', server: u.host, server_port: port, uuid: u.userinfo };
  if (flow) outbound.flow = flow;
  const tls = buildTls(q, u.host, { realityAllowed: true });
  if (tls) outbound.tls = tls;
  const transport = buildTransport(transportFromQuery(q), !!tls);
  if (transport) outbound.transport = transport;
  return makeProfile(u.fragment, 'vless', u.host, port, outbound);
}

function parseVmess(raw: string): ParsedProfile {
  // Two forms: base64 JSON (v2rayN) or standard URI (uuid@host:port?...)
  const after = raw.trim().slice('vmess://'.length);
  const beforeHash = after.split('#')[0];
  if (!beforeHash.split('?')[0].includes('@')) {
    const body = beforeHash.split('?')[0];
    const json = tryB64(body);
    if (!json) throw new LinkError('vmess: bad base64');
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(json);
    } catch {
      throw new LinkError('vmess: bad json');
    }
    const server = String(j.add ?? '').trim();
    const port = parseInt(String(j.port ?? ''), 10);
    const uuid = String(j.id ?? '').trim();
    if (!uuid) throw new LinkError('vmess: missing id');
    const net = String(j.net ?? '').toLowerCase().trim() || 'tcp';
    const host = String(j.host ?? '');
    const path = String(j.path ?? '');
    const headerType = String(j.type ?? '');
    const tlsFlag = String(j.tls ?? '').toLowerCase() === 'tls';
    const outbound: Record<string, unknown> = {
      type: 'vmess',
      server,
      server_port: port,
      uuid,
      security: String(j.scy ?? 'auto') || 'auto',
      alter_id: parseInt(String(j.aid ?? '0'), 10) || 0,
    };
    if (tlsFlag) {
      const tls: Record<string, unknown> = { enabled: true, server_name: String(j.sni ?? '') || server };
      if (isTruthyParam(String(j.insecure ?? ''))) tls.insecure = true;
      const alpn = String(j.alpn ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (alpn.length) tls.alpn = alpn;
      if (String(j.fp ?? '')) tls.utls = { enabled: true, fingerprint: String(j.fp) };
      outbound.tls = tls;
    }
    let transport: Record<string, unknown> | undefined;
    if (net === 'ws' || net === 'websocket') {
      transport = { type: 'ws', path: path || '/' };
      if (host) transport.headers = { Host: host };
    } else if (net === 'grpc') {
      transport = { type: 'grpc', service_name: path || '' };
    } else if (net === 'h2' || net === 'http') {
      transport = { type: 'http', path: path || '/' };
      if (host) transport.host = host.split(',').map((h) => h.trim()).filter(Boolean);
    } else if (net === 'httpupgrade') {
      transport = { type: 'httpupgrade', path: path || '/' };
      if (host) transport.host = host;
    } else if (net !== 'tcp' && net !== 'raw') {
      throw new LinkError(`vmess: unsupported transport ${net}`);
    }
    void headerType;
    if (transport) outbound.transport = transport;
    const name = String(j.ps ?? u_fragment(raw)).trim();
    return makeProfile(name, 'vmess', server, port, outbound);
  }
  // URI form
  const u = parseUri(raw);
  const q = u.query;
  if (!u.userinfo) throw new LinkError('vmess: missing uuid');
  const port = Number.isFinite(u.port) ? u.port : 443;
  const outbound: Record<string, unknown> = { type: 'vmess', server: u.host, server_port: port, uuid: u.userinfo, security: 'auto', alter_id: 0 };
  const tls = buildTls(q, u.host, {});
  if (tls) outbound.tls = tls;
  const transport = buildTransport(transportFromQuery(q), !!tls);
  if (transport) outbound.transport = transport;
  return makeProfile(u.fragment, 'vmess', u.host, port, outbound);
}

function u_fragment(raw: string): string {
  const i = raw.indexOf('#');
  return i >= 0 ? safeDecode(raw.slice(i + 1)) : '';
}

function parseTrojan(raw: string): ParsedProfile {
  const u = parseUri(raw);
  if (!u.userinfo) throw new LinkError('trojan: missing password');
  const q = { security: 'tls', ...u.query };
  const port = Number.isFinite(u.port) ? u.port : 443;
  const outbound: Record<string, unknown> = { type: 'trojan', server: u.host, server_port: port, password: u.userinfo };
  const tls = buildTls(q, u.host, { defaultTls: true });
  if (tls) outbound.tls = tls;
  const transport = buildTransport(transportFromQuery(u.query), !!tls);
  if (transport) outbound.transport = transport;
  return makeProfile(u.fragment, 'trojan', u.host, port, outbound);
}

function parseShadowsocks(raw: string): ParsedProfile {
  let s = raw.trim();
  let fragment = '';
  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) {
    fragment = safeDecode(s.slice(hashIdx + 1));
    s = s.slice(0, hashIdx);
  }
  let body = s.slice('ss://'.length);
  let query = '';
  const qIdx = body.indexOf('?');
  if (qIdx >= 0) {
    query = body.slice(qIdx + 1);
    body = body.slice(0, qIdx);
  }
  let method = '';
  let password = '';
  let host = '';
  let port = NaN;
  if (body.includes('@')) {
    const at = body.lastIndexOf('@');
    const userinfo = body.slice(0, at);
    const hp = body.slice(at + 1);
    if (userinfo.includes(':')) {
      const [m, p] = userinfo.split(':');
      method = safeDecode(m).toLowerCase();
      password = safeDecode(p);
    } else {
      const dec = tryB64(safeDecode(userinfo));
      if (!dec || !dec.includes(':')) throw new LinkError('ss: bad userinfo');
      const idx = dec.indexOf(':');
      method = dec.slice(0, idx).toLowerCase();
      password = dec.slice(idx + 1);
    }
    host = hp.startsWith('[') ? hp.slice(1, hp.indexOf(']')) : hp.slice(0, hp.lastIndexOf(':'));
    port = parseInt(hp.slice(hp.lastIndexOf(':') + 1), 10);
  } else {
    const dec = tryB64(body);
    if (!dec) throw new LinkError('ss: bad body');
    const m = dec.match(/^(.+?):(.*)@\[?([^\]]+?)\]?:(\d+)\/?$/);
    if (!m) throw new LinkError('ss: bad legacy body');
    method = m[1].toLowerCase();
    password = m[2];
    host = m[3];
    port = parseInt(m[4], 10);
  }
  if (!method || !password) throw new LinkError('ss: missing method/password');
  const outbound: Record<string, unknown> = { type: 'shadowsocks', server: host, server_port: port, method, password };
  if (query) {
    const params = new URLSearchParams(query);
    const plugin = (params.get('plugin') || '').trim();
    if (plugin) {
      const parts = plugin
        .split(';')
        .map((x) => x.trim())
        .filter(Boolean);
      const name = (parts[0] || '').toLowerCase();
      const mode = (parts.find((x) => x.toLowerCase().startsWith('obfs='))?.split('=')[1] || 'http').toLowerCase();
      const hostOpt = parts.find((x) => x.toLowerCase().startsWith('obfs-host='));
      // Only simple-obfs in HTTP mode maps onto sing-box's bundled obfs handling; never rewrite other modes.
      if ((name === 'obfs-local' || name === 'simple-obfs' || name === 'obfs') && mode === 'http') {
        outbound.plugin = 'obfs-local';
        outbound.plugin_opts = `obfs=http${hostOpt ? `;${hostOpt}` : ''}`;
      }
    }
  }
  return makeProfile(fragment, 'shadowsocks', host, port, outbound);
}

/** Split `user:pass` from link userinfo, accepting the base64-encoded `user:pass` form (v2rayN). */
function splitUserPass(userinfo: string): { username?: string; password?: string } {
  if (!userinfo) return {};
  let s = userinfo;
  if (!s.includes(':')) {
    const dec = tryB64(safeDecode(s));
    if (dec && dec.includes(':')) s = dec;
  }
  const idx = s.indexOf(':');
  if (idx >= 0) return { username: s.slice(0, idx), password: s.slice(idx + 1) };
  return { username: s };
}

function parseSocks(raw: string): ParsedProfile {
  const u = parseUri(raw);
  const port = Number.isFinite(u.port) ? u.port : 1080;
  const outbound: Record<string, unknown> = { type: 'socks', server: u.host, server_port: port, version: '5' };
  const cred = splitUserPass(u.userinfo);
  if (cred.username !== undefined) outbound.username = cred.username;
  if (cred.password !== undefined) outbound.password = cred.password;
  return makeProfile(u.fragment, 'socks', u.host, port, outbound);
}

function parseHttpProxyLine(raw: string): ParsedProfile | null {
  // Only plain http(s)://host:port[/] lines with optional user:pass and no query/path beyond '/'
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  const hashIdx = s.indexOf('#');
  let fragment = '';
  if (hashIdx >= 0) {
    fragment = safeDecode(s.slice(hashIdx + 1));
    s = s.slice(0, hashIdx);
  }
  if (s.includes('?')) return null;
  const u = parseUri(s);
  if (!Number.isFinite(u.port)) return null;
  if (u.path && u.path !== '/') return null;
  if (u.scheme !== 'http' && u.scheme !== 'https') return null;
  const outbound: Record<string, unknown> = { type: 'http', server: u.host, server_port: u.port };
  const cred = splitUserPass(u.userinfo);
  if (cred.username !== undefined) outbound.username = cred.username;
  if (cred.password !== undefined) outbound.password = cred.password;
  if (u.scheme === 'https') outbound.tls = { enabled: true, server_name: u.host };
  return makeProfile(fragment, 'http', u.host, u.port, outbound);
}

/** "20000-30000,40000" / "20000:30000/40000" → sing-box `server_ports`: ["20000:30000","40000:40000"]. */
function toServerPorts(raw: string): string[] | undefined {
  const tokens = raw
    .split(/[,\/]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const t of tokens) {
    const m = t.match(/^(\d+)(?:[-:](\d+))?$/);
    if (!m) return undefined;
    const a = parseInt(m[1], 10);
    const b = m[2] ? parseInt(m[2], 10) : a;
    if (a < 1 || b > 65535 || b < a) return undefined;
    out.push(`${a}:${b}`);
  }
  return out.length ? out : undefined;
}

/** Seconds (number or "30"/"30s") → sing-box duration string "30s". */
function toHopInterval(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return `${Math.max(1, Math.round(n))}s`;
}

function parseHysteria2(raw: string): ParsedProfile {
  const u = parseUri(raw);
  const q = u.query;
  const port = Number.isFinite(u.port) ? u.port : 443;
  const password = u.userinfo;
  if (!password) throw new LinkError('hysteria2: missing auth');
  const outbound: Record<string, unknown> = { type: 'hysteria2', server: u.host, server_port: port, password };
  const serverPorts = toServerPorts(q.mport || q.ports || '');
  if (serverPorts) outbound.server_ports = serverPorts;
  const hop = toHopInterval(q.mportinterval || q.mportInterval || q.hop_interval || q.hopInterval);
  if (hop) outbound.hop_interval = hop;
  const obfsPass = q['obfs-password'] || q.obfsPassword || '';
  if (obfsPass || (q.obfs || '').toLowerCase() === 'salamander') {
    if (obfsPass) outbound.obfs = { type: 'salamander', password: obfsPass };
  }
  const up = parseFloat(q.upmbps || q.up || '');
  const down = parseFloat(q.downmbps || q.down || '');
  if (Number.isFinite(up) && up > 0) outbound.up_mbps = Math.round(up);
  if (Number.isFinite(down) && down > 0) outbound.down_mbps = Math.round(down);
  const tls = buildTls({ ...q, security: q.security || 'tls' }, u.host, { defaultTls: true, alpnDefault: ['h3'] });
  if (tls) outbound.tls = tls;
  return makeProfile(u.fragment, 'hysteria2', u.host, port, outbound);
}

function parseTuic(raw: string): ParsedProfile {
  const u = parseUri(raw);
  const q = u.query;
  const port = Number.isFinite(u.port) ? u.port : 443;
  const idx = u.userinfo.indexOf(':');
  if (idx < 0) throw new LinkError('tuic: expected uuid:password');
  const uuid = u.userinfo.slice(0, idx);
  const password = u.userinfo.slice(idx + 1);
  if (!uuid) throw new LinkError('tuic: missing uuid');
  const outbound: Record<string, unknown> = { type: 'tuic', server: u.host, server_port: port, uuid, password };
  const cc = q.congestion_control || q.congestion_controller || q.cc || '';
  if (cc) outbound.congestion_control = cc;
  const relay = q.udp_relay_mode || '';
  if (relay) outbound.udp_relay_mode = relay;
  const tls = buildTls({ ...q, security: q.security || 'tls' }, u.host, { defaultTls: true, alpnDefault: ['h3'] });
  if (tls) outbound.tls = tls;
  return makeProfile(u.fragment, 'tuic', u.host, port, outbound);
}

function makeWireguardEndpoint(opts: {
  server: string;
  port: number;
  privateKey: string;
  publicKey: string;
  presharedKey?: string;
  address: string[];
  mtu: number;
  reserved?: number[];
}): Record<string, unknown> {
  const peer: Record<string, unknown> = {
    address: opts.server,
    port: opts.port,
    public_key: opts.publicKey,
    allowed_ips: ['0.0.0.0/0', '::/0'],
    persistent_keepalive_interval: 25,
  };
  if (opts.presharedKey) peer.pre_shared_key = opts.presharedKey;
  if (opts.reserved && opts.reserved.length === 3) peer.reserved = opts.reserved;
  return {
    type: 'wireguard',
    system: false,
    mtu: opts.mtu,
    address: opts.address.length ? opts.address : ['172.16.0.2/32'],
    private_key: opts.privateKey,
    peers: [peer],
  };
}

function parseWireguard(raw: string): ParsedProfile {
  const u = parseUri(raw);
  const q = u.query;
  const privateKey = u.userinfo;
  const publicKey = q.publickey || q.publicKey || q.public_key || '';
  const port = Number.isFinite(u.port) ? u.port : 51820;
  if (!privateKey || !publicKey) throw new LinkError('wireguard: missing keys');
  const address = (q.address || '172.16.0.2/32')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const mtu = parseInt(q.mtu || '1420', 10) || 1420;
  const reserved = (q.reserved || '')
    .split(',')
    .map((x) => parseInt(x.trim(), 10))
    .filter((n) => Number.isInteger(n));
  const endpoint = makeWireguardEndpoint({
    server: u.host,
    port,
    privateKey,
    publicKey,
    presharedKey: q.presharedkey || q.pre_shared_key || undefined,
    address,
    mtu,
    reserved: reserved.length === 3 ? reserved : undefined,
  });
  return makeProfile(u.fragment, 'wireguard', u.host, port, endpoint);
}

function parseWireguardConf(text: string): ParsedProfile | null {
  // Null-prototype maps + a section whitelist: a hostile `[__proto__]` section must not touch Object.prototype.
  const sections: Record<string, Record<string, string>> = Object.create(null);
  let cur = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const m = line.match(/^\[(\w+)\]$/);
    if (m) {
      const name = m[1].toLowerCase();
      if (name !== 'interface' && name !== 'peer') {
        cur = '';
        continue;
      }
      cur = name;
      if (cur === 'peer' && sections.peer) return null; // only a single peer supported
      sections[cur] = sections[cur] ?? Object.create(null);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0 || !cur) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const val = line.slice(eq + 1).trim();
    // WireGuard allows repeated Address lines (IPv4 and IPv6 on separate lines).
    const prev = sections[cur][key];
    sections[cur][key] = key === 'address' && prev ? `${prev},${val}` : val;
  }
  const iface = sections.interface;
  const peer = sections.peer;
  if (!iface || !peer) return null;
  const privateKey = iface.privatekey;
  const publicKey = peer.publickey;
  const endpoint = peer.endpoint;
  if (!privateKey || !publicKey || !endpoint) return null;
  const cIdx = endpoint.lastIndexOf(':');
  if (cIdx < 0) return null;
  const host = endpoint.slice(0, cIdx).replace(/^\[|\]$/g, '');
  const port = parseInt(endpoint.slice(cIdx + 1), 10);
  const address = (iface.address || '172.16.0.2/32')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const mtu = parseInt(iface.mtu || '1420', 10) || 1420;
  const reserved = (peer.reserved || '')
    .split(',')
    .map((x) => parseInt(x.trim(), 10))
    .filter((n) => Number.isInteger(n));
  const outbound = makeWireguardEndpoint({
    server: host,
    port,
    privateKey,
    publicKey,
    presharedKey: peer.presharedkey || undefined,
    address,
    mtu,
    reserved: reserved.length === 3 ? reserved : undefined,
  });
  return makeProfile('', 'wireguard', host, port, outbound);
}

// ---------------------------------------------------------------- sing-box JSON import

function looksLikeOutbound(o: unknown): o is Record<string, unknown> {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const t = (o as Record<string, unknown>).type;
  return typeof t === 'string' && PROXY_TYPES.includes(t as ProtocolType);
}

/** Remove references to tags that only existed in the source config (would break sing-box startup). */
function sanitizeOutboundRefs(o: Record<string, unknown>): void {
  delete o.detour;
  delete o.domain_resolver;
  if (o.dial && typeof o.dial === 'object' && !Array.isArray(o.dial)) {
    const dial = { ...(o.dial as Record<string, unknown>) };
    delete dial.detour;
    delete dial.domain_resolver;
    if (Object.keys(dial).length) o.dial = dial;
    else delete o.dial;
  }
}

/** sing-box < 1.11 wireguard outbound (server/server_port/peer_public_key/local_address) → endpoint shape. */
function legacyWireguardToEndpoint(o: Record<string, unknown>): Record<string, unknown> | null {
  const server = String(o.server ?? '');
  const port = parseInt(String(o.server_port ?? ''), 10);
  const privateKey = String(o.private_key ?? '');
  const publicKey = String(o.peer_public_key ?? '');
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535 || !privateKey || !publicKey) return null;
  const address = (Array.isArray(o.local_address) ? o.local_address.map(String) : typeof o.local_address === 'string' ? [o.local_address] : [])
    .map((s) => s.trim())
    .filter(Boolean);
  const peer: Record<string, unknown> = {
    address: server,
    port,
    public_key: publicKey,
    allowed_ips: ['0.0.0.0/0', '::/0'],
    persistent_keepalive_interval: 25,
  };
  if (typeof o.peer_pre_shared_key === 'string' && o.peer_pre_shared_key) peer.pre_shared_key = o.peer_pre_shared_key;
  if (Array.isArray(o.reserved) && o.reserved.length === 3) peer.reserved = o.reserved.map((n) => Number(n) || 0);
  return {
    type: 'wireguard',
    system: false,
    mtu: typeof o.mtu === 'number' && o.mtu > 0 ? o.mtu : 1408,
    address: address.length ? address : ['172.16.0.2/32'],
    private_key: privateKey,
    peers: [peer],
  };
}

function profileFromOutbound(o: Record<string, unknown>, nameHint?: string): ParsedProfile | null {
  const type = o.type as ProtocolType;
  if (!PROXY_TYPES.includes(type)) return null;
  let server = '';
  let port = NaN;
  let outbound: Record<string, unknown> | undefined;
  if (type === 'wireguard') {
    const first = Array.isArray(o.peers) ? (o.peers[0] as Record<string, unknown> | undefined) : undefined;
    if (first && typeof first === 'object') {
      // Endpoint shape (sing-box 1.11+): a single peer with server/port, plus required address.
      server = String(first.address ?? '');
      port = parseInt(String(first.port ?? ''), 10);
      if (!o.private_key || !first.public_key || !Array.isArray(o.address) || o.address.length === 0) return null;
    } else {
      // Legacy outbound shape: convert instead of importing an invalid endpoint that breaks startup.
      const ep = legacyWireguardToEndpoint(o);
      if (!ep) return null;
      server = String(o.server ?? '');
      port = parseInt(String(o.server_port ?? ''), 10);
      outbound = ep;
    }
  } else {
    server = String(o.server ?? '');
    port = parseInt(String(o.server_port ?? ''), 10);
  }
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!outbound) outbound = { ...o };
  delete outbound.tag;
  sanitizeOutboundRefs(outbound);
  if (type === 'wireguard' && outbound.system === true) outbound.system = false; // system mode needs admin
  // Validate per-type minimums
  if (type === 'vless' || type === 'vmess') {
    if (!outbound.uuid) return null;
    if (type === 'vless' && typeof outbound.flow === 'string') {
      const f = normalizeFlow(outbound.flow);
      if (f) outbound.flow = f;
      else delete outbound.flow;
    }
  } else if (type === 'trojan') {
    if (!outbound.password) return null;
  } else if (type === 'shadowsocks') {
    if (!outbound.method || !outbound.password) return null;
  } else if (type === 'hysteria2') {
    if (!outbound.password) return null;
  } else if (type === 'tuic') {
    if (!outbound.uuid || !outbound.password) return null;
  } else if (type === 'socks' || type === 'http') {
    outbound.version = type === 'socks' ? '5' : outbound.version;
    if (type === 'http' && outbound.version === undefined) delete outbound.version;
  }
  const name = (nameHint ?? (typeof o.tag === 'string' ? o.tag : '')).trim();
  return makeProfile(name, type, server, port, outbound);
}

// ---------------------------------------------------------------- Xray JSON config import (Happ-style subscriptions)

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function strOf(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

function intOf(v: unknown): number {
  if (typeof v === 'number') return Math.trunc(v);
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return parseInt(v.trim(), 10);
  return NaN;
}

function isXrayConfig(o: unknown): o is Record<string, unknown> {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const cfg = o as Record<string, unknown>;
  if (typeof cfg.type === 'string') return false;
  if (!Array.isArray(cfg.outbounds)) return false;
  return cfg.outbounds.some((x) => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).protocol === 'string');
}

function xrayTls(stream: Record<string, unknown>, host: string): Record<string, unknown> | undefined {
  const security = strOf(stream.security).toLowerCase();
  if (!security || security === 'none') return undefined;
  if (security === 'reality') {
    const rs = asRecord(stream.realitySettings);
    const pbk = strOf(rs.publicKey ?? rs.public_key);
    if (!pbk) throw new LinkError('xray: reality without public key');
    const tls: Record<string, unknown> = { enabled: true };
    const sni = strOf(rs.serverName ?? rs.server_name) || host;
    if (sni) tls.server_name = sni;
    tls.utls = { enabled: true, fingerprint: strOf(rs.fingerprint) || 'chrome' };
    tls.reality = { enabled: true, public_key: pbk, short_id: strOf(rs.shortId ?? rs.short_id) };
    return tls;
  }
  if (security !== 'tls' && security !== 'xtls') return undefined;
  const ts = asRecord(stream.tlsSettings);
  const tls: Record<string, unknown> = { enabled: true };
  const sni = strOf(ts.serverName ?? ts.server_name) || host;
  if (sni) tls.server_name = sni;
  if (ts.allowInsecure === true || ts.allowInsecure === 'true') tls.insecure = true;
  if (Array.isArray(ts.alpn)) {
    const alpn = ts.alpn.map((x) => strOf(x)).filter(Boolean);
    if (alpn.length) tls.alpn = alpn;
  }
  const fp = strOf(ts.fingerprint);
  if (fp) tls.utls = { enabled: true, fingerprint: fp };
  return tls;
}

function xrayTransport(stream: Record<string, unknown>): Record<string, unknown> | undefined {
  const network = strOf(stream.network).toLowerCase() || 'tcp';
  switch (network) {
    case 'tcp':
    case 'raw':
      return undefined;
    case 'ws':
    case 'websocket': {
      const ws = asRecord(stream.wsSettings);
      const t: Record<string, unknown> = { type: 'ws', path: strOf(ws.path) || '/' };
      const headers = asRecord(ws.headers);
      const hostHeader = strOf(ws.host) || strOf(headers.Host ?? headers.host);
      if (hostHeader) t.headers = { Host: hostHeader };
      const maxEarly = intOf(ws.maxEarlyData);
      if (Number.isFinite(maxEarly) && maxEarly > 0) t.max_early_data = maxEarly;
      const edh = strOf(ws.earlyDataHeaderName);
      if (edh) t.early_data_header_name = edh;
      return t;
    }
    case 'grpc': {
      const gs = asRecord(stream.grpcSettings);
      return { type: 'grpc', service_name: strOf(gs.serviceName ?? gs.service_name) };
    }
    case 'h2':
    case 'http': {
      const hs = asRecord(stream.httpSettings);
      const t: Record<string, unknown> = { type: 'http', path: strOf(hs.path) || '/' };
      const hosts = Array.isArray(hs.host) ? hs.host.map((x) => strOf(x)).filter(Boolean) : strOf(hs.host) ? [strOf(hs.host)] : [];
      if (hosts.length) t.host = hosts;
      return t;
    }
    case 'httpupgrade': {
      const hs = asRecord(stream.httpupgradeSettings);
      const t: Record<string, unknown> = { type: 'httpupgrade', path: strOf(hs.path) || '/' };
      const h = strOf(hs.host);
      if (h) t.host = h;
      return t;
    }
    default:
      throw new LinkError(`xray: unsupported transport: ${network}`);
  }
}

/** Convert one Xray outbound (vless/vmess/trojan/shadowsocks/socks/http) to a sing-box outbound. */
function xrayOutboundToSingBox(o: Record<string, unknown>): Record<string, unknown> | null {
  const proto = strOf(o.protocol).toLowerCase();
  const settings = asRecord(o.settings);
  const stream = asRecord(o.streamSettings);
  const attach = (ob: Record<string, unknown>, address: string, defaultTls = false): Record<string, unknown> => {
    const tls = defaultTls && strOf(stream.security).toLowerCase() === '' ? { enabled: true, server_name: address } : xrayTls(stream, address);
    if (tls) ob.tls = tls;
    const tr = xrayTransport(stream);
    if (tr) ob.transport = tr;
    return ob;
  };
  const firstServer = (): Record<string, unknown> => {
    if (Array.isArray(settings.servers)) return asRecord(settings.servers[0]);
    return {};
  };
  const firstVnext = (): { node: Record<string, unknown>; user: Record<string, unknown> } => {
    const node = Array.isArray(settings.vnext) ? asRecord(settings.vnext[0]) : {};
    const user = node && Array.isArray(node.users) ? asRecord(node.users[0]) : {};
    return { node, user };
  };

  if (proto === 'vless') {
    const { node, user } = firstVnext();
    const address = strOf(node.address ?? settings.address);
    const port = intOf(node.port ?? settings.port);
    const id = strOf(user.id ?? settings.id);
    const enc = strOf(user.encryption ?? settings.encryption);
    const flow = normalizeFlow(strOf(user.flow ?? settings.flow));
    if (!address || !id) return null;
    if (enc && enc.toLowerCase() !== 'none') throw new LinkError(`xray: unsupported vless encryption: ${enc}`);
    const ob: Record<string, unknown> = { type: 'vless', server: address, server_port: Number.isInteger(port) ? port : 443, uuid: id };
    if (flow) ob.flow = flow;
    return attach(ob, address);
  }
  if (proto === 'vmess') {
    const { node, user } = firstVnext();
    const address = strOf(node.address ?? settings.address);
    const port = intOf(node.port ?? settings.port);
    const id = strOf(user.id ?? settings.id);
    if (!address || !id) return null;
    const cipher = strOf(user.security ?? settings.security ?? o.security) || 'auto';
    const alterId = intOf(user.alterId ?? settings.alterId);
    const ob: Record<string, unknown> = {
      type: 'vmess',
      server: address,
      server_port: Number.isInteger(port) ? port : 443,
      uuid: id,
      security: cipher,
      alter_id: Number.isFinite(alterId) ? alterId : 0,
    };
    return attach(ob, address);
  }
  if (proto === 'trojan') {
    const server = firstServer();
    const address = strOf(settings.address ?? server.address);
    const port = intOf(settings.port ?? server.port);
    const password = strOf(settings.password ?? server.password);
    if (!address || !password) return null;
    const ob: Record<string, unknown> = { type: 'trojan', server: address, server_port: Number.isInteger(port) ? port : 443, password };
    return attach(ob, address, true);
  }
  if (proto === 'shadowsocks') {
    const server = firstServer();
    const address = strOf(settings.address ?? server.address);
    const port = intOf(settings.port ?? server.port);
    const rawMethod = strOf(settings.method ?? server.method).toLowerCase();
    const method = rawMethod === 'chacha20-poly1305' ? 'chacha20-ietf-poly1305' : rawMethod === 'xchacha20-poly1305' ? 'xchacha20-ietf-poly1305' : rawMethod;
    const password = strOf(settings.password ?? server.password);
    if (!address || !method || !password) return null;
    return { type: 'shadowsocks', server: address, server_port: Number.isInteger(port) ? port : 443, method, password };
  }
  if (proto === 'socks' || proto === 'http') {
    const server = firstServer();
    const address = strOf(settings.address ?? server.address);
    const port = intOf(settings.port ?? server.port);
    if (!address) return null;
    const user = Array.isArray(server.users) ? asRecord(server.users[0]) : {};
    const username = strOf(settings.user ?? settings.username ?? user.user ?? user.username);
    const password = strOf(settings.pass ?? settings.password ?? user.pass ?? user.password);
    const ob: Record<string, unknown> = { type: proto, server: address, server_port: Number.isInteger(port) ? port : 1080 };
    if (proto === 'socks') ob.version = '5';
    if (username) ob.username = username;
    if (password) ob.password = password;
    return proto === 'http' ? attach(ob, address) : ob;
  }
  return null;
}

const XRAY_PROXY_PROTOCOLS = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http']);

/** Parse a full Xray client config (one item of a Happ subscription) into profiles, including balancers. */
function parseXrayConfig(cfg: Record<string, unknown>): ParseResult {
  const profiles: ParsedProfile[] = [];
  const errors: string[] = [];
  const remarks = strOf(cfg.remarks).trim();
  const outbounds = (Array.isArray(cfg.outbounds) ? cfg.outbounds : []).map(asRecord);
  const byTag = new Map<string, Record<string, unknown>>();
  for (const o of outbounds) {
    const tag = strOf(o.tag);
    if (tag && !byTag.has(tag)) byTag.set(tag, o);
  }
  const isProxy = (o: Record<string, unknown>): boolean => XRAY_PROXY_PROTOCOLS.has(strOf(o.protocol).toLowerCase());
  const proxyList = outbounds.filter(isProxy);
  const convert = (o: Record<string, unknown>): Record<string, unknown> | null => {
    try {
      return xrayOutboundToSingBox(o);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : 'xray: unsupported outbound');
      return null;
    }
  };

  const routing = asRecord(cfg.routing);
  const balancers = (Array.isArray(routing.balancers) ? routing.balancers : []).map(asRecord);
  const usedTags = new Set<string>();
  let groupAdded = false;

  for (const b of balancers) {
    const selectors = (Array.isArray(b.selector) ? b.selector : []).map((s) => strOf(s)).filter(Boolean);
    const fallback = strOf(b.fallbackTag);
    const memberObjs: Record<string, unknown>[] = [];
    for (const o of proxyList) {
      const tag = strOf(o.tag);
      if (!tag) continue;
      const selected = selectors.some((sel) => tag === sel || tag.startsWith(sel)) || (!!fallback && tag === fallback);
      if (!selected) continue;
      usedTags.add(tag);
      const ob = convert(o);
      if (ob && typeof ob.server === 'string' && ob.server) memberObjs.push(ob);
    }
    if (!memberObjs.length) continue;
    const name = remarks || strOf(b.tag) || 'Auto';
    if (memberObjs.length === 1) {
      const p = profileFromOutbound({ ...memberObjs[0] }, name);
      if (p) profiles.push(p);
      else errors.push('xray: unsupported balancer outbound');
      continue;
    }
    const first = profileFromOutbound({ ...memberObjs[0] }, name);
    if (!first) {
      errors.push('xray: unsupported balancer outbound');
      continue;
    }
    const group: ServerGroup = { strategy: 'urltest', outbounds: memberObjs };
    profiles.push({ ...first, group, linkKey: profileLinkKey({ outbound: memberObjs[0], group }) });
    groupAdded = true;
    break;
  }
  const xrayRouting = parseXrayRouting(cfg);
  if (groupAdded) return { profiles, errors, routing: xrayRouting };

  const referenced: string[] = [];
  for (const raw of Array.isArray(routing.rules) ? routing.rules : []) {
    const r = asRecord(raw);
    const t = strOf(r.outboundTag);
    const o = t ? byTag.get(t) : undefined;
    if (o && isProxy(o) && !usedTags.has(t) && !referenced.includes(t)) referenced.push(t);
  }
  const chosen = referenced.length ? referenced.map((t) => byTag.get(t)!) : proxyList.filter((o) => !usedTags.has(strOf(o.tag)));
  chosen.forEach((o, i) => {
    const ob = convert(o);
    if (!ob) return;
    let name = remarks;
    if (name && chosen.length > 1) name = `${remarks} · ${strOf(o.tag) || i + 1}`;
    if (!name) name = strOf(o.tag) || '';
    const p = profileFromOutbound(ob, name);
    if (p) profiles.push(p);
    else errors.push('xray: unsupported outbound');
  });
  if (!profiles.length && !errors.length) errors.push('xray: no proxy outbounds');
  return { profiles, errors, routing: xrayRouting };
}

/** Map an Xray routing rule target (outboundTag / balancerTag) to a portable target. */
function xrayTarget(rule: Record<string, unknown>, byTag: Map<string, Record<string, unknown>>): RouteTarget | null {
  if (strOf(rule.balancerTag)) return 'proxy';
  const tag = strOf(rule.outboundTag);
  if (!tag) return null;
  const ob = byTag.get(tag);
  const proto = strOf(ob?.protocol).toLowerCase();
  const lower = tag.toLowerCase();
  if (proto === 'freedom' || proto === 'direct' || lower === 'direct' || lower === 'direct-out' || lower.includes('direct')) return 'direct';
  if (proto === 'blackhole' || proto === 'block' || proto === 'dns' || lower === 'block' || lower.includes('block') || lower.includes('blackhole')) return 'block';
  return 'proxy';
}

/**
 * Convert Xray/Happ `routing.rules` into portable subscription rules:
 * domain/full/keyword, geosite:, ip/geoip:, port, process → direct/proxy/block.
 * Rules restricted by unsupported keys (source, user, inboundTag) are skipped rather than widened.
 */
export function parseXrayRouting(cfg: Record<string, unknown>): SubRouteRule[] | null {
  const routing = asRecord(cfg.routing);
  const rules = Array.isArray(routing.rules) ? routing.rules : [];
  if (!rules.length) return null;
  const byTag = new Map<string, Record<string, unknown>>();
  for (const raw of Array.isArray(cfg.outbounds) ? cfg.outbounds : []) {
    const o = asRecord(raw);
    const tag = strOf(o.tag);
    if (tag && !byTag.has(tag)) byTag.set(tag, o);
  }
  const out: SubRouteRule[] = [];
  const push = (kind: SubRouteRule['kind'], rawValue: unknown, target: RouteTarget) => {
    if (out.length >= 500) return;
    if (kind === 'final') {
      out.push({ kind, value: '', target });
      return;
    }
    const value = cleanMatcherValue(kind, rawValue);
    if (!value) return;
    out.push({ kind, value, target });
  };
  for (const raw of rules) {
    if (out.length >= 500) break;
    const rule = asRecord(raw);
    if (rule.source !== undefined || rule.user !== undefined || rule.inboundTag !== undefined) continue;
    const target = xrayTarget(rule, byTag);
    if (!target) continue;
    let matched = false;
    const domains = Array.isArray(rule.domain) ? rule.domain : [];
    for (const rawDomain of domains) {
      if (typeof rawDomain !== 'string') continue;
      const d = rawDomain.trim();
      let kind: SubRouteRule['kind'] = 'domain-keyword';
      let value = d;
      if (/^(ext:)?geosite(\.dat)?:/i.test(d)) {
        kind = 'geosite';
        value = d.replace(/^(ext:)?geosite(\.dat)?:/i, '').trim();
      } else if (d.toLowerCase().startsWith('full:')) {
        kind = 'domain';
        value = d.slice(5);
      } else if (d.toLowerCase().startsWith('domain:')) {
        kind = 'domain-suffix';
        value = d.slice(7);
      } else if (d.toLowerCase().startsWith('keyword:')) {
        kind = 'domain-keyword';
        value = d.slice(8);
      } else if (d.toLowerCase().startsWith('regexp:')) {
        continue;
      }
      push(kind, value, target);
      matched = true;
    }
    const ips = Array.isArray(rule.ip) ? rule.ip : [];
    for (const rawIp of ips) {
      if (typeof rawIp !== 'string') continue;
      const v = rawIp.trim();
      if (/^(ext:)?geoip(\.dat)?:/i.test(v)) {
        const code = v.replace(/^(ext:)?geoip(\.dat)?:/i, '').trim();
        if (!/^(lan|private)$/i.test(code)) push('geoip', code, target);
      } else {
        push('ip-cidr', v, target);
      }
      matched = true;
    }
    const ports = typeof rule.port === 'string' ? rule.port.split(',') : typeof rule.port === 'number' ? [String(rule.port)] : [];
    for (const p of ports) {
      const t = p.trim();
      if (!t) continue;
      if (t.includes('-')) push('port', t.replace('-', '-'), target);
      else push('port', t, target);
      matched = true;
    }
    const procs = Array.isArray(rule.process) ? rule.process : typeof rule.process === 'string' ? [rule.process] : [];
    for (const p of procs) {
      if (typeof p !== 'string') continue;
      const base = p.trim().split(/[\\/]/).pop() ?? '';
      if (base) {
        push('process-name', base, target);
        matched = true;
      }
    }
    if (!matched) {
      // A catch-all rule (e.g. {"outboundTag":"direct"}) becomes the subscription's final target.
      const hasUnsupportedMatcher = ['protocol', 'network', 'attrs'].some((k) => rule[k] !== undefined && String(rule[k]).trim() !== '');
      if (!hasUnsupportedMatcher) out.push({ kind: 'final', value: '', target });
    }
  }
  return out.length ? out : null;
}

function parseSingBoxJson(j: unknown): ParseResult {
  const profiles: ParsedProfile[] = [];
  const errors: string[] = [];
  if (Array.isArray(j)) {
    let routing: SubRouteRule[] | null = null;
    for (const item of j) {
      if (typeof item === 'string') {
        // One malformed link must not discard the valid ones next to it.
        try {
          const r = parseLinkLine(item);
          if (r) profiles.push(r);
          else errors.push('unrecognised link in array');
        } catch (e) {
          errors.push(e instanceof Error ? e.message : 'unrecognised link in array');
        }
      } else if (looksLikeOutbound(item)) {
        try {
          const p = profileFromOutbound(item);
          if (p) profiles.push(p);
        } catch (e) {
          errors.push(e instanceof Error ? e.message : 'unsupported outbound object');
        }
      } else if (isXrayConfig(item)) {
        const r = parseXrayConfig(item);
        profiles.push(...r.profiles);
        errors.push(...r.errors);
        if (!routing && r.routing && r.routing.length) routing = r.routing;
      }
    }
    return { profiles, errors, routing };
  }
  if (looksLikeOutbound(j)) {
    const p = profileFromOutbound(j);
    if (p) return { profiles: [p], errors };
    errors.push('unsupported outbound object');
    return { profiles, errors };
  }
  if (isXrayConfig(j)) return parseXrayConfig(j);
  if (j && typeof j === 'object') {
    const cfg = j as Record<string, unknown>;
    const arr = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
    for (const o of arr) {
      if (!looksLikeOutbound(o)) continue;
      const p = profileFromOutbound(o);
      if (p) profiles.push(p);
      else errors.push(`unsupported outbound: ${String((o as Record<string, unknown>).type)}`);
    }
    if (Array.isArray(cfg.endpoints)) {
      for (const o of cfg.endpoints) {
        if (!looksLikeOutbound(o)) continue;
        const p = profileFromOutbound(o);
        if (p) profiles.push(p);
      }
    }
    if (!arr.length && !Array.isArray(cfg.endpoints)) {
      // maybe it's a Clash-like JSON with proxies
      if (Array.isArray(cfg.proxies)) {
        const clash = parseClashProxies(cfg.proxies);
        return { profiles: clash.profiles, errors: clash.errors, routing: parseClashRules(cfg.rules) };
      }
    }
    return { profiles, errors, routing: parseSingBoxRouting(cfg) };
  }
  return { profiles, errors, routing: null };
}

// ---------------------------------------------------------------- subscription routing rules

function clashTarget(raw: string | undefined): RouteTarget | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return null;
  if (s === 'DIRECT' || s === 'PASS') return 'direct';
  if (s === 'REJECT' || s === 'REJECT-DROP' || s === 'BLOCK' || s === 'DROP') return 'block';
  return 'proxy';
}

function cleanRuleValue(v: string): string {
  return v.trim().replace(/^['"]|['"]$/g, '').trim();
}

/** Parse Clash `rules:` entries into portable subscription rules. */
export function parseClashRules(lines: unknown): SubRouteRule[] | null {
  if (!Array.isArray(lines)) return null;
  const out: SubRouteRule[] = [];
  for (const raw of lines) {
    if (typeof raw !== 'string') continue;
    const parts = raw.split(',').map((p) => p.trim());
    const type = (parts[0] ?? '').toUpperCase();
    let kind: SubRouteRule['kind'];
    let value = '';
    let targetRaw = '';
    if (type === 'MATCH' || type === 'FINAL') {
      kind = 'final';
      targetRaw = parts[1] ?? '';
    } else if (
      type === 'DOMAIN' ||
      type === 'DOMAIN-SUFFIX' ||
      type === 'DOMAIN-KEYWORD' ||
      type === 'IP-CIDR' ||
      type === 'IP-CIDR6' ||
      type === 'GEOIP' ||
      type === 'GEOSITE' ||
      type === 'PROCESS-NAME' ||
      type === 'PROCESS-PATH'
    ) {
      value = cleanRuleValue(parts[1] ?? '');
      targetRaw = parts[2] ?? '';
      if (type === 'DOMAIN') kind = 'domain';
      else if (type === 'DOMAIN-SUFFIX') kind = 'domain-suffix';
      else if (type === 'DOMAIN-KEYWORD') kind = 'domain-keyword';
      else if (type === 'GEOIP') kind = 'geoip';
      else if (type === 'GEOSITE') kind = 'geosite';
      else if (type === 'PROCESS-NAME' || type === 'PROCESS-PATH') kind = 'process-name';
      else kind = 'ip-cidr';
      if (!value) continue;
      if (kind === 'process-name') value = value.split(/[\\/]/).pop() ?? '';
      if (kind === 'domain' || kind === 'domain-suffix' || kind === 'domain-keyword') value = value.toLowerCase();
      if (kind === 'ip-cidr' && !/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(value)) continue;
      if (kind === 'geoip') {
        if (/^(LAN|PRIVATE)$/i.test(value)) continue; // already handled by the built-in private rules
        value = value.toUpperCase();
      }
      if (kind === 'geosite') value = value.toLowerCase().replace(/[^a-z0-9_-]/g, '');
      if (!value || value.length > 200) continue;
    } else {
      continue;
    }
    const target = clashTarget(targetRaw);
    if (!target) continue;
    const cleaned = kind === 'final' ? '' : cleanMatcherValue(kind, value);
    if (kind !== 'final' && !cleaned) continue;
    out.push({ kind, value: cleaned, target });
    if (out.length >= 500) break;
  }
  return out.length ? out : null;
}

function singBoxTarget(rule: Record<string, unknown>): RouteTarget | null {
  const action = typeof rule.action === 'string' ? rule.action : '';
  if (action === 'reject' || action === 'reject-drop') return 'block';
  if (action && action !== 'route') return null;
  const outbound = typeof rule.outbound === 'string' ? rule.outbound.toLowerCase() : '';
  if (!outbound) return null;
  if (outbound === 'direct' || outbound.includes('direct')) return 'direct';
  return 'proxy';
}

/** Parse basic sing-box `route.rules` + `route.final` into portable subscription rules. */
export function parseSingBoxRouting(cfg: Record<string, unknown>): SubRouteRule[] | null {
  const route = cfg.route;
  if (!route || typeof route !== 'object') return null;
  const r = route as Record<string, unknown>;
  const out: SubRouteRule[] = [];
  const allowedKeys = new Set(['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr', 'geoip', 'process_name', 'outbound', 'action', 'method', 'invert']);
  const pushValues = (kind: SubRouteRule['kind'], vals: unknown, target: RouteTarget) => {
    const arr = Array.isArray(vals) ? vals : [vals];
    for (const v of arr) {
      if (typeof v !== 'string') continue;
      let value = cleanRuleValue(v);
      if (!value || value.length > 200) continue;
      if (kind === 'domain' || kind === 'domain-suffix' || kind === 'domain-keyword') value = value.toLowerCase();
      if (kind === 'ip-cidr' && !/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(value)) continue;
      if (kind === 'geoip') {
        if (/^(LAN|PRIVATE)$/i.test(value)) continue;
        value = value.toUpperCase();
      }
      out.push({ kind, value, target });
    }
  };
  const rules = Array.isArray(r.rules) ? r.rules : [];
  for (const raw of rules) {
    if (!raw || typeof raw !== 'object') continue;
    const rule = raw as Record<string, unknown>;
    if (Object.keys(rule).some((k) => !allowedKeys.has(k))) continue;
    if (rule.invert === true) continue;
    const target = singBoxTarget(rule);
    if (!target) continue;
    if (typeof rule.domain === 'string' || Array.isArray(rule.domain)) pushValues('domain', rule.domain, target);
    if (typeof rule.domain_suffix === 'string' || Array.isArray(rule.domain_suffix)) pushValues('domain-suffix', rule.domain_suffix, target);
    if (typeof rule.domain_keyword === 'string' || Array.isArray(rule.domain_keyword)) pushValues('domain-keyword', rule.domain_keyword, target);
    if (typeof rule.ip_cidr === 'string' || Array.isArray(rule.ip_cidr)) pushValues('ip-cidr', rule.ip_cidr, target);
    if (typeof rule.geoip === 'string' || Array.isArray(rule.geoip)) pushValues('geoip', rule.geoip, target);
    if (typeof rule.process_name === 'string' || Array.isArray(rule.process_name)) pushValues('process-name', rule.process_name, target);
    if (out.length >= 500) break;
  }
  if (typeof r.final === 'string' && out.length < 500) {
    const f = r.final.toLowerCase();
    out.push({ kind: 'final', value: '', target: f === 'direct' ? 'direct' : f === 'block' || f === 'reject' ? 'block' : 'proxy' });
  }
  return out.length ? out : null;
}

// ---------------------------------------------------------------- Clash YAML / proxies

function parseClashProxies(list: unknown[]): ParseResult {
  const profiles: ParsedProfile[] = [];
  const errors: string[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    try {
      const prof = clashProxyToProfile(p);
      if (prof) profiles.push(prof);
      else errors.push(`unsupported proxy type: ${String(p.type)}`);
    } catch (e) {
      errors.push(`clash proxy "${String(p.name ?? '?')}": ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { profiles, errors };
}

function truthy(v: unknown): boolean {
  return v === true || v === 'true' || v === 1 || v === '1';
}

function clashProxyToProfile(p: Record<string, unknown>): ParsedProfile | null {
  const type = String(p.type ?? '').toLowerCase();
  const name = String(p.name ?? '').trim();
  const server = String(p.server ?? '').trim();
  const port = parseInt(String(p.port ?? ''), 10);
  if (!server || !Number.isInteger(port)) throw new LinkError('missing server/port');
  const wsOpts = (p['ws-opts'] ?? {}) as Record<string, unknown>;
  const grpcOpts = (p['grpc-opts'] ?? {}) as Record<string, unknown>;
  const realityOpts = (p['reality-opts'] ?? {}) as Record<string, unknown>;
  const networkRaw = String(p.network ?? 'tcp').toLowerCase();
  const network = networkRaw === '' ? 'tcp' : networkRaw;
  const sni = String(p.servername ?? p.sni ?? '');
  const fp = String(p['client-fingerprint'] ?? '');
  const insecure = truthy(p['skip-cert-verify']);
  const alpn = Array.isArray(p.alpn) ? p.alpn.map(String) : typeof p.alpn === 'string' ? p.alpn.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const wsHost = (() => {
    const h = (wsOpts.headers as Record<string, unknown> | undefined)?.Host ?? (wsOpts.headers as Record<string, unknown> | undefined)?.host ?? wsOpts.host;
    if (Array.isArray(h)) return String(h[0] ?? '');
    return h ? String(h) : '';
  })();

  const h2Opts = (p['h2-opts'] ?? {}) as Record<string, unknown>;
  const httpOpts = (p['http-opts'] ?? {}) as Record<string, unknown>;
  const hostList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v ? [v] : []);
  const firstPath = (v: unknown, fallback: string): string => (Array.isArray(v) ? String(v[0] ?? fallback) : typeof v === 'string' && v ? v : fallback);

  const transportFor = (): Record<string, unknown> | undefined => {
    if (network === 'ws' || network === 'websocket') {
      const path = String(wsOpts.path ?? '/');
      // Mihomo marks HTTPUpgrade as network: ws + ws-opts.v2ray-http-upgrade: true.
      if (truthy(wsOpts['v2ray-http-upgrade']) || truthy(p['v2ray-http-upgrade'])) {
        return { type: 'httpupgrade', path, ...(wsHost ? { host: wsHost } : {}) };
      }
      const t: Record<string, unknown> = { type: 'ws', path };
      if (wsHost) t.headers = { Host: wsHost };
      return t;
    }
    if (network === 'grpc') return { type: 'grpc', service_name: String(grpcOpts['grpc-service-name'] ?? '') };
    if (network === 'h2' || network === 'http') {
      const hosts = hostList(network === 'h2' ? h2Opts.host ?? wsHost : httpOpts.host ?? wsHost);
      const path = firstPath(network === 'h2' ? h2Opts.path ?? wsOpts.path : httpOpts.path ?? wsOpts.path, '/');
      return { type: 'http', path, ...(hosts.length ? { host: hosts } : {}) };
    }
    if (network === 'httpupgrade') return { type: 'httpupgrade', path: String(wsOpts.path ?? '/'), ...(wsHost ? { host: wsHost } : {}) };
    if (network === 'tcp' || network === 'raw') return undefined;
    throw new LinkError(`unsupported network ${network}`);
  };

  const tlsFor = (defaultTls: boolean, reality: boolean): Record<string, unknown> | undefined => {
    const tlsOn = reality || defaultTls || truthy(p.tls);
    if (!tlsOn) return undefined;
    const tls: Record<string, unknown> = { enabled: true, server_name: sni || server };
    if (insecure && !reality) tls.insecure = true;
    if (alpn.length) tls.alpn = alpn;
    if (reality) {
      tls.utls = { enabled: true, fingerprint: fp || 'chrome' };
      tls.reality = { enabled: true, public_key: String(realityOpts['public-key'] ?? ''), short_id: String(realityOpts['short-id'] ?? '') };
      if (!tls.reality || !(tls.reality as Record<string, unknown>).public_key) throw new LinkError('reality without public-key');
    } else if (fp) {
      tls.utls = { enabled: true, fingerprint: fp };
    }
    return tls;
  };

  if (type === 'vless') {
    const uuid = String(p.uuid ?? '');
    if (!uuid) throw new LinkError('missing uuid');
    const reality = !!p['reality-opts'];
    const ob: Record<string, unknown> = { type: 'vless', server, server_port: port, uuid };
    if (p.flow) ob.flow = String(p.flow);
    const tls = tlsFor(false, reality);
    if (tls) ob.tls = tls;
    const tr = transportFor();
    if (tr) ob.transport = tr;
    return makeProfile(name, 'vless', server, port, ob);
  }
  if (type === 'vmess') {
    const uuid = String(p.uuid ?? '');
    if (!uuid) throw new LinkError('missing uuid');
    const ob: Record<string, unknown> = { type: 'vmess', server, server_port: port, uuid, security: String(p.cipher ?? 'auto') || 'auto', alter_id: parseInt(String(p.alterId ?? p.alterid ?? '0'), 10) || 0 };
    const tls = tlsFor(false, false);
    if (tls) ob.tls = tls;
    const tr = transportFor();
    if (tr) ob.transport = tr;
    return makeProfile(name, 'vmess', server, port, ob);
  }
  if (type === 'trojan') {
    const password = String(p.password ?? '');
    if (!password) throw new LinkError('missing password');
    const ob: Record<string, unknown> = { type: 'trojan', server, server_port: port, password };
    const tls = tlsFor(true, false);
    if (tls) ob.tls = tls;
    const tr = transportFor();
    if (tr) ob.transport = tr;
    return makeProfile(name, 'trojan', server, port, ob);
  }
  if (type === 'ss' || type === 'shadowsocks') {
    const method = String(p.cipher ?? '').toLowerCase(); // sing-box accepts lowercase cipher names only
    const password = String(p.password ?? '');
    if (!method || !password) throw new LinkError('missing cipher/password');
    const ob: Record<string, unknown> = { type: 'shadowsocks', server, server_port: port, method, password };
    const plugin = String(p.plugin ?? '').toLowerCase();
    const po = (p['plugin-opts'] ?? {}) as Record<string, unknown>;
    if (plugin) {
      if (plugin === 'obfs' || plugin === 'obfs-local' || plugin === 'simple-obfs') {
        const mode = String(po.mode ?? 'http').toLowerCase();
        if (mode !== 'http') throw new LinkError(`unsupported obfs mode: ${mode}`);
        ob.plugin = 'obfs-local';
        ob.plugin_opts = `obfs=http${po.host ? `;obfs-host=${String(po.host)}` : ''}`;
      } else {
        // Never emit plugin_opts without a plugin sing-box can launch.
        throw new LinkError(`unsupported shadowsocks plugin: ${plugin}`);
      }
    }
    return makeProfile(name, 'shadowsocks', server, port, ob);
  }
  if (type === 'socks5' || type === 'socks') {
    const ob: Record<string, unknown> = { type: 'socks', server, server_port: port, version: '5' };
    if (p.username) ob.username = String(p.username);
    if (p.password) ob.password = String(p.password);
    if (truthy(p.tls)) ob.tls = { enabled: true, server_name: server };
    return makeProfile(name, 'socks', server, port, ob);
  }
  if (type === 'http') {
    const ob: Record<string, unknown> = { type: 'http', server, server_port: port };
    if (p.username) ob.username = String(p.username);
    if (p.password) ob.password = String(p.password);
    if (truthy(p.tls)) ob.tls = { enabled: true, server_name: sni || server };
    return makeProfile(name, 'http', server, port, ob);
  }
  if (type === 'hysteria2' || type === 'hy2') {
    const password = String(p.password ?? p.auth ?? '');
    if (!password) throw new LinkError('missing password');
    const ob: Record<string, unknown> = { type: 'hysteria2', server, server_port: port, password };
    const rawPorts = Array.isArray(p.ports) ? p.ports.map(String).join(',') : typeof p.ports === 'string' ? p.ports : '';
    const serverPorts = toServerPorts(rawPorts);
    if (serverPorts) ob.server_ports = serverPorts;
    const hop = toHopInterval(p['hop-interval']);
    if (hop) ob.hop_interval = hop;
    if (p.obfs) ob.obfs = { type: 'salamander', password: String(p['obfs-password'] ?? '') };
    const tls: Record<string, unknown> = { enabled: true, server_name: sni || server };
    if (insecure) tls.insecure = true;
    if (alpn.length) tls.alpn = alpn;
    ob.tls = tls;
    return makeProfile(name, 'hysteria2', server, port, ob);
  }
  if (type === 'tuic') {
    const uuid = String(p.uuid ?? '');
    const password = String(p.password ?? '');
    if (!uuid || !password) throw new LinkError('missing uuid/password');
    const ob: Record<string, unknown> = { type: 'tuic', server, server_port: port, uuid, password };
    if (p['congestion-controller']) ob.congestion_control = String(p['congestion-controller']);
    if (p['udp-relay-mode']) ob.udp_relay_mode = String(p['udp-relay-mode']);
    const tls: Record<string, unknown> = { enabled: true, server_name: sni || server, alpn: alpn.length ? alpn : ['h3'] };
    if (insecure) tls.insecure = true;
    ob.tls = tls;
    return makeProfile(name, 'tuic', server, port, ob);
  }
  return null;
}

// ---------------------------------------------------------------- line dispatch

export function parseLinkLine(rawLine: string): ParsedProfile | null {
  const line = rawLine.trim();
  if (!line || line.startsWith('#') || line.startsWith('//')) return null;
  const lower = line.toLowerCase();
  if (lower.startsWith('vless://')) return parseVless(line);
  if (lower.startsWith('vmess://')) return parseVmess(line);
  if (lower.startsWith('trojan://')) return parseTrojan(line);
  if (lower.startsWith('ss://')) return parseShadowsocks(line);
  if (lower.startsWith('socks://') || lower.startsWith('socks5://')) return parseSocks(line);
  if (lower.startsWith('hysteria2://') || lower.startsWith('hy2://')) return parseHysteria2(line);
  if (lower.startsWith('tuic://')) return parseTuic(line);
  if (lower.startsWith('wireguard://') || lower.startsWith('wg://')) return parseWireguard(line);
  if (lower.startsWith('http://') || lower.startsWith('https://')) return parseHttpProxyLine(line);
  return null;
}

function decodeBody(raw: string): string {
  let s = raw.replace(/^\uFEFF/, '').trim();
  if (!s) return '';
  if (s.startsWith('#') || s.startsWith('//') || s.startsWith('/*') || s.startsWith('{') || s.startsWith('[')) return s;
  if (/^[ \t]*proxies[ \t]*:/m.test(s)) return s;
  if (s.includes('://') || s.includes('[Interface]')) return s;
  // base64 body
  const dec = tryB64(s.split(/\s+/).join(''));
  if (dec && (dec.includes('://') || /^\s*[{[]/.test(dec) || /^[ \t]*proxies[ \t]*:/m.test(dec) || dec.includes('[Interface]'))) return dec.trim();
  return s;
}

function stripCommentLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => !/^\s*#\s*[A-Za-z0-9_-]+\s*:/.test(l))
    .join('\n');
}

/** Parse any supported subscription body / pasted blob into profiles. */
export function parseLinks(rawInput: string): ParseResult {
  // Drop `# key: value` metadata comment lines first so a body that starts with
  // `# subscription-userinfo: …` still gets its base64 payload decoded.
  const body = decodeBody(stripCommentLines(rawInput));
  if (!body) return { profiles: [], errors: ['empty input'] };

  // WireGuard .conf (must be tested before the JSON branch: it starts with '[')
  if (/^\s*\[Interface\]/im.test(body)) {
    const p = parseWireguardConf(body);
    return p ? { profiles: [p], errors: [] } : { profiles: [], errors: ['unsupported WireGuard config (need [Interface] + single [Peer] with Endpoint)'] };
  }

  // JSON
  if (body.startsWith('{') || body.startsWith('[')) {
    try {
      return parseSingBoxJson(JSON.parse(body));
    } catch (e) {
      return { profiles: [], errors: [`invalid JSON: ${e instanceof Error ? e.message : String(e)}`] };
    }
  }

  // Clash YAML
  if (/^[ \t]*(?:"proxies"|'proxies'|proxies)[ \t]*:/m.test(body)) {
    try {
      const doc = YAML.parse(body) as Record<string, unknown>;
      if (doc && Array.isArray(doc.proxies)) {
        const clash = parseClashProxies(doc.proxies);
        return { profiles: clash.profiles, errors: clash.errors, routing: parseClashRules(doc.rules) };
      }
      return { profiles: [], errors: ['YAML has no proxies list'] };
    } catch (e) {
      return { profiles: [], errors: [`invalid YAML: ${e instanceof Error ? e.message : String(e)}`] };
    }
  }

  // Link lines
  const cleaned = stripCommentLines(body);
  const profiles: ParsedProfile[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    try {
      const p = parseLinkLine(line);
      if (!p) {
        errors.push('unrecognised line');
        continue;
      }
      if (seen.has(p.linkKey)) continue;
      seen.add(p.linkKey);
      profiles.push(p);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  return { profiles, errors, routing: null };
}
