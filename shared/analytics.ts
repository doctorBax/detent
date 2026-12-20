// Shared error-reporting helpers (Electron main + Android WebView bridge).
// Reports are only sent when the user enables the setting; this module never touches storage.

export const ANALYTICS_ENDPOINT = 'https://dizo.188.244.41.92.sslip.io/v1/errors';

export interface AnalyticsMeta {
  appVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  language: string;
}

/** Remove secrets/paths/URL query strings and bound the length before an error leaves the device. */
export function sanitizeAnalyticsText(input: unknown, max = 2000, multiline = true): string {
  let s = typeof input === 'string' ? input : input == null ? '' : String(input);
  // URLs: keep only scheme + host, drop paths/query (subscription links embed tokens in both).
  s = s.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, (raw) => {
    try {
      const u = new URL(raw);
      if (u.protocol === 'http:' || u.protocol === 'https:') return `${u.protocol}//${u.host}/…`;
    } catch {
      /* fall through */
    }
    return '[link]';
  });
  // Home directories can contain the user's real name.
  s = s.replace(/[A-Za-z]:\\Users\\[^\\\s]+/gi, '%USERPROFILE%');
  s = s.replace(/\/Users\/[^/\s]+/g, '~').replace(/\/home\/[^/\s]+/g, '~');
  // Strip control characters (keep newlines/tabs if multiline).
  s = multiline
    ? s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    : s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  if (!multiline) s = s.replace(/\s+/g, ' ');
  return s.trim().slice(0, max);
}

export function sanitizeAnalyticsContext(input: unknown, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 1) return out;
  let count = 0;
  for (const [rawKey, value] of Object.entries(input as Record<string, unknown>)) {
    if (count >= 16) break;
    const key = String(rawKey).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32);
    if (!key) continue;
    if (typeof value === 'string') out[key] = sanitizeAnalyticsText(value, 200, false);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (Array.isArray(value)) {
      out[key] = value
        .slice(0, 8)
        .map((x) => (typeof x === 'string' ? sanitizeAnalyticsText(x, 80, false) : typeof x === 'number' || typeof x === 'boolean' ? x : null))
        .filter((x) => x !== null);
    } else if (value && typeof value === 'object' && depth === 0) {
      out[key] = sanitizeAnalyticsContext(value, depth + 1);
    }
    count++;
  }
  return out;
}

export function buildAnalyticsPayload(meta: AnalyticsMeta, source: string, message: string, context?: Record<string, unknown>): Record<string, unknown> {
  return {
    v: 1,
    appVersion: sanitizeAnalyticsText(meta.appVersion, 32, false),
    platform: sanitizeAnalyticsText(meta.platform, 16, false),
    arch: sanitizeAnalyticsText(meta.arch, 16, false),
    osRelease: sanitizeAnalyticsText(meta.osRelease, 64, false),
    language: sanitizeAnalyticsText(meta.language, 16, false),
    source: sanitizeAnalyticsText(source, 64, false) || 'unknown',
    message: sanitizeAnalyticsText(message, 2000, true) || 'unknown error',
    occurredAt: new Date().toISOString(),
    context: sanitizeAnalyticsContext(context ?? {}),
  };
}
