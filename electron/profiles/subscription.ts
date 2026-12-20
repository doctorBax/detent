// Subscription HTTP fetch + metadata parsing (Chumpy-compatible spoof presets, HWID headers, userinfo).
import { MAX_UPDATE_INTERVAL_MIN, type Subscription } from '../../shared/types';
import type { Identity } from '../data/store';
import { parseLinks, type ParseResult } from './links';

export const DIZO_VERSION = '0.1.16';
export const HAPP_VERSION = '4.11.2';
export const INCY_VERSION = '4.0.1';
const MAX_BODY = 8 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

export interface SubscriptionMeta {
  title: string | null;
  expireAt: number | null;
  totalBytes: number | null;
  usedBytes: number | null;
  updateIntervalMin: number | null;
}

export function normalizeSubUrl(input: string, allowHttp: boolean): { ok: true; url: string } | { ok: false; error: string } {
  let s = input.trim();
  if (!s) return { ok: false, error: 'Пустая ссылка' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: 'Некорректная ссылка' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: 'Поддерживаются только http(s)-ссылки' };
  if (u.protocol === 'http:' && !allowHttp) return { ok: false, error: 'Ссылка без TLS запрещена (включите «Разрешить HTTP» в дополнительных настройках)' };
  if (u.username || u.password) return { ok: false, error: 'Ссылка не должна содержать логин и пароль' };
  return { ok: true, url: u.toString() };
}

export function buildSubscriptionHeaders(sub: Pick<Subscription, 'userAgentPreset' | 'customUserAgent' | 'sendHwid'>, identity: Identity, locale: string): Record<string, string> {
  const lang = (locale || 'ru').slice(0, 2).toLowerCase();
  const preset = sub.userAgentPreset;
  const h: Record<string, string> = {};
  const deviceHeaders = () => {
    h['x-device-locale'] = lang;
    h['x-device-os'] = 'Windows';
    h['x-ver-os'] = '11';
    h['x-device-model'] = 'Desktop';
    h['accept-encoding'] = 'gzip';
  };
  if (preset === 'happ') {
    h['User-Agent'] = `Happ/${HAPP_VERSION}/Windows/Dizo/${DIZO_VERSION}/${identity.userId}`;
    deviceHeaders();
    if (sub.sendHwid) h['x-hwid'] = identity.hwid;
  } else if (preset === 'incy') {
    h['User-Agent'] = `INCY/${INCY_VERSION}/Windows/Dizo/${DIZO_VERSION}/${identity.userId}`;
    deviceHeaders();
    if (sub.sendHwid) {
      h['x-hwid'] = identity.hwid;
      h['X-Device-ID'] = identity.hwid;
    }
  } else if (preset === 'v2rayn') {
    h['User-Agent'] = 'v2rayN/7.10';
    h['Accept'] = '*/*';
    if (sub.sendHwid) h['x-hwid'] = identity.hwid;
  } else if (preset === 'clash') {
    h['User-Agent'] = 'Clash/1.18.0';
    h['Accept'] = '*/*';
    if (sub.sendHwid) h['x-hwid'] = identity.hwid;
  } else if (preset === 'custom' && sub.customUserAgent) {
    h['User-Agent'] = sub.customUserAgent;
    h['Accept'] = '*/*';
    if (sub.sendHwid) h['x-hwid'] = identity.hwid;
  } else {
    h['User-Agent'] = `Dizo/${DIZO_VERSION} (Windows NT 10.0; Win64; x64)`;
    h['Accept'] = '*/*';
    if (sub.sendHwid) h['x-hwid'] = identity.hwid;
  }
  return h;
}

export class SubscriptionFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubscriptionFetchError';
  }
}

const MAX_REDIRECTS = 8;

/** Identity / device headers that must never be forwarded to a different origin after a redirect. */
export function stripIdentityHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    const lk = k.toLowerCase();
    if (lk === 'x-hwid' || lk === 'x-device-id' || lk.startsWith('x-device-') || lk.startsWith('x-ver-')) continue;
    if (lk === 'user-agent') {
      out[k] = `Dizo/${DIZO_VERSION}`; // the preset UA embeds the user id — replace it with a neutral one
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** Read the response body with a hard byte cap (applies to the decoded stream, so gzip bombs are bounded). */
async function readBodyLimited(res: Response, max: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > max) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new SubscriptionFetchError('Ответ слишком большой');
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks, total);
}

const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_CONNECTION_TIMED_OUT']);

function fetchError(e: unknown): SubscriptionFetchError {
  const parts: string[] = [];
  let timedOut = false;
  let cur: unknown = e;
  for (let depth = 0; cur && depth < 5; depth++) {
    if (cur instanceof Error) {
      const c = cur as Error & { code?: unknown; cause?: unknown; name?: unknown };
      if (c.message) parts.push(c.message);
      if (typeof c.code === 'string' && c.code) {
        if (TIMEOUT_CODES.has(c.code)) timedOut = true;
        if (!parts.includes(c.code)) parts.push(c.code);
      }
      const name = typeof c.name === 'string' ? c.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') timedOut = true;
      if (/timed out|timeout error|curl timeout|operation was aborted/i.test(c.message ?? '')) timedOut = true;
      cur = c.cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  const msg = ([...new Set(parts)].join(': ') || String(e)).replace(/\s+/g, ' ').trim();
  if (timedOut) return new SubscriptionFetchError('Таймаут соединения');
  return new SubscriptionFetchError(`Сеть недоступна: ${msg}`);
}

export async function fetchSubscription(
  sub: Pick<Subscription, 'url' | 'userAgentPreset' | 'customUserAgent' | 'sendHwid' | 'allowInsecureHttp'>,
  identity: Identity,
  locale: string,
  fetcher: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init),
): Promise<{ body: string; headers: Record<string, string>; status: number }> {
  const norm = normalizeSubUrl(sub.url, sub.allowInsecureHttp);
  if (!norm.ok) throw new SubscriptionFetchError(norm.error);
  const headers = buildSubscriptionHeaders(sub, identity, locale);
  const origin = new URL(norm.url).origin;
  const originUrl = new URL(origin);
  const sameIdentityOrigin = (u: URL): boolean =>
    u.origin === origin ||
    // http→https on the exact same host is the same provider: keep its UA/HWID.
    (originUrl.protocol === 'http:' && u.protocol === 'https:' && u.host === originUrl.host);
  let current = norm.url;
  let res: Response | null = null;

  // Manual redirect loop: every hop is re-validated (no silent https → http downgrade) and identity
  // headers are dropped when the redirect leaves the origin the user entered.
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const hopHeaders = sameIdentityOrigin(new URL(current)) ? headers : stripIdentityHeaders(headers);
    try {
      res = await fetcher(current, {
        method: 'GET',
        headers: hopHeaders,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw fetchError(e);
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) break;
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    if (hop === MAX_REDIRECTS) throw new SubscriptionFetchError('Слишком много перенаправлений');
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new SubscriptionFetchError('Некорректное перенаправление');
    }
    const nextNorm = normalizeSubUrl(next.toString(), sub.allowInsecureHttp);
    if (!nextNorm.ok) throw new SubscriptionFetchError(nextNorm.error);
    current = nextNorm.url;
    res = null;
  }
  if (!res) throw new SubscriptionFetchError('Сеть недоступна');
  if (!res.ok) throw new SubscriptionFetchError(`HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_BODY) throw new SubscriptionFetchError('Ответ слишком большой');
  let buf: Buffer;
  try {
    buf = await readBodyLimited(res, MAX_BODY);
  } catch (e) {
    if (e instanceof SubscriptionFetchError) throw e;
    throw fetchError(e);
  }
  const body = buf.toString('utf8').replace(/^\uFEFF/, '');
  if (!body.trim()) throw new SubscriptionFetchError('Пустой ответ');
  const outHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    outHeaders[k.toLowerCase()] = v;
  });
  return { body, headers: outHeaders, status: res.status };
}

export interface ParsedSubscriptionFetch {
  res: Awaited<ReturnType<typeof fetchSubscription>>;
  parsed: ParseResult;
}

/**
 * Some providers return a reduced link list for an unknown User-Agent, and only expose the full
 * Xray/Happ config with the "Авто" balancer when the client identifies as Happ. Keep Dizo as the
 * default identity, but if its response has no balancer group, retry once as Happ and prefer that
 * response when it adds a group (or more servers).
 */
export async function fetchSubscriptionParsed(
  sub: Pick<Subscription, 'url' | 'userAgentPreset' | 'customUserAgent' | 'sendHwid' | 'allowInsecureHttp'>,
  identity: Identity,
  locale: string,
  fetcher: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init),
): Promise<ParsedSubscriptionFetch> {
  const res = await fetchSubscription(sub, identity, locale, fetcher);
  const parsed = parseLinks(res.body);
  if (sub.userAgentPreset !== 'dizo' || parsed.profiles.some((p) => p.group)) return { res, parsed };
  try {
    const altRes = await fetchSubscription({ ...sub, userAgentPreset: 'happ' }, identity, locale, fetcher);
    const altParsed = parseLinks(altRes.body);
    const better = altParsed.profiles.some((p) => p.group) || altParsed.profiles.length > parsed.profiles.length;
    if (better && altParsed.profiles.length > 0) return { res: altRes, parsed: altParsed };
  } catch {
    /* keep the original response when the Happ retry fails */
  }
  return { res, parsed };
}

function decodeTitle(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (/^base64:/i.test(s)) {
    const payload = s.slice(7).trim();
    if (!payload || !/^[A-Za-z0-9+/=_-]+$/.test(payload)) return null; // garbage payload: no title
    const dec = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const cleaned = dec.replace(/[\u0000-\u001f\u007f\ufffd]/g, '').trim();
    if (!cleaned) return null;
    s = cleaned;
  } else {
    try {
      s = decodeURIComponent(s.replace(/\+/g, '%2B'));
    } catch {
      /* keep raw */
    }
  }
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s || null;
}

function parseUserinfo(raw: string): { expireAt: number | null; totalBytes: number | null; usedBytes: number | null } | null {
  if (!raw.trim()) return null;
  const out: Record<string, number> = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim().toLowerCase();
    const v = Number(part.slice(eq + 1).trim());
    if (Number.isFinite(v)) out[k] = v;
  }
  const upload = out.upload ?? 0;
  const download = out.download ?? 0;
  const total = out.total ?? 0;
  const expire = out.expire ?? 0;
  return {
    expireAt: expire > 0 ? Math.floor(expire) : null,
    totalBytes: total > 0 ? total : null,
    usedBytes: upload + download > 0 ? upload + download : total > 0 ? 0 : null,
  };
}

/** Merge HTTP headers and body `# key: value` comment lines (headers win, per key). */
export function parseSubscriptionMeta(headers: Record<string, string>, body: string): SubscriptionMeta {
  const fromBody: Record<string, string> = {};
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^\s*#\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (m) {
      const k = m[1].toLowerCase();
      if (!(k in fromBody) && m[2].trim()) fromBody[k] = m[2].trim();
    }
  }
  const get = (k: string): string | undefined => (headers[k] && headers[k].trim() ? headers[k].trim() : fromBody[k]);
  const titleRaw = get('profile-title');
  let title: string | null = titleRaw ? decodeTitle(titleRaw) : null;
  if (!title) {
    const cd = headers['content-disposition'];
    if (cd) {
      // RFC 5987: filename*=UTF-8''percent-encoded — strip the charset'lang' prefix before decoding.
      const ext = cd.match(/filename\*\s*=\s*(?:[A-Za-z0-9_-]+)?'[^']*'([^;]+)/i);
      if (ext) title = decodeTitle(ext[1].trim().replace(/^"|"$/g, '').replace(/\.(txt|list)$/i, ''));
      if (!title) {
        const m = cd.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i);
        const rawName = (m?.[1] ?? m?.[2] ?? '').trim();
        if (rawName) title = decodeTitle(rawName.replace(/\.(txt|list)$/i, '').trim());
      }
    }
  }
  const ui = get('subscription-userinfo');
  const info = ui ? parseUserinfo(ui) : null;
  const ivRaw = get('profile-update-interval');
  let updateIntervalMin: number | null = null;
  if (ivRaw) {
    const hrs = parseFloat(ivRaw.split(';')[0].trim());
    if (Number.isFinite(hrs) && hrs > 0) updateIntervalMin = Math.max(1, Math.min(MAX_UPDATE_INTERVAL_MIN, Math.round(hrs * 60)));
  }
  return {
    title: title || null,
    expireAt: info?.expireAt ?? null,
    totalBytes: info?.totalBytes ?? null,
    usedBytes: info?.usedBytes ?? null,
    updateIntervalMin,
  };
}
