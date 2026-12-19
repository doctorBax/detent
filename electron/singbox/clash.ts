// Minimal Clash API client for sing-box's experimental.clash_api.
// Verified shapes (research/clashapi): /version, /proxies, /proxies/{name}/delay, PUT /proxies/{group},
// /connections (chains innermost-first, metadata.*), DELETE /connections[/:id], /traffic WebSocket {"up","down"}.
import WebSocket from 'ws';
import type { ConnectionEntry, ConnectionsState } from '../../shared/types';

export class ClashError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ClashError';
    this.status = status;
  }
}

export interface ClashConnectionRaw {
  id: string;
  chains?: string[];
  download?: number;
  upload?: number;
  start?: string;
  rule?: string;
  rulePayload?: string;
  metadata?: {
    host?: string;
    destinationIP?: string;
    destinationPort?: string | number;
    network?: string;
    processPath?: string;
    sniffHost?: string;
    type?: string;
  };
}

/** "domain_suffix=slow.local => route(proxy)" → {rule:"domain_suffix", payload:"slow.local"}; final rules → Match. */
export function parseRuleString(raw: string | undefined): { rule: string; payload: string } {
  if (!raw) return { rule: 'Match', payload: '' };
  const m = raw.match(/^\s*([A-Za-z0-9_-]+)(?:=(.*?))?\s*=>/);
  const kind = (m?.[1] ?? '').toLowerCase();
  const payload = (m?.[2] ?? '').trim();
  if (!kind || kind === 'final' || kind === 'match' || kind === 'default') return { rule: 'Match', payload: '' };
  return { rule: kind, payload };
}

export function mapConnection(raw: ClashConnectionRaw): ConnectionEntry {
  const md = raw.metadata ?? {};
  const parsed = parseRuleString(raw.rule);
  const port = Number(md.destinationPort ?? 0) || 0;
  const host = md.host || md.sniffHost || '';
  const proc = md.processPath ? md.processPath.split(/[\\/]/).pop() ?? null : null;
  return {
    id: raw.id,
    host,
    destinationIP: md.destinationIP ?? '',
    destinationPort: port,
    network: md.network ?? 'tcp',
    rule: parsed.rule,
    rulePayload: raw.rulePayload || parsed.payload,
    chains: Array.isArray(raw.chains) ? raw.chains : [],
    upload: Number(raw.upload ?? 0) || 0,
    download: Number(raw.download ?? 0) || 0,
    start: raw.start ?? '',
    process: proc,
  };
}

export class ClashClient {
  private base: string;
  private secret: string;

  constructor(port: number, secret: string) {
    this.base = `http://127.0.0.1:${port}`;
    this.secret = secret;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.secret}`, ...extra };
  }

  private async req<T>(method: string, path: string, opts: { body?: unknown; timeoutMs?: number } = {}): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 4000);
    try {
      const res = await fetch(`${this.base}${path}`, {
        method,
        headers: this.headers(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal,
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const j = (await res.json()) as { message?: string };
          if (j?.message) msg = j.message;
        } catch {
          /* ignore */
        }
        throw new ClashError(res.status, msg);
      }
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      if (!text) return undefined as T;
      return JSON.parse(text) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async version(): Promise<{ version: string }> {
    return this.req('GET', '/version', { timeoutMs: 1500 });
  }

  async proxies(): Promise<{ proxies: Record<string, { type: string; now?: string; all?: string[]; alive?: boolean; history?: { delay: number }[] }> }> {
    return this.req('GET', '/proxies');
  }

  async getProxy(name: string): Promise<{ type: string; now?: string; all?: string[] }> {
    return this.req('GET', `/proxies/${encodeURIComponent(name)}`);
  }

  /** URL-test one specific outbound through the core. Resolves with delay in ms; throws on failure. */
  async delayTest(name: string, url: string, timeoutMs: number): Promise<number> {
    const qs = `url=${encodeURIComponent(url)}&timeout=${Math.round(timeoutMs)}`;
    const r = await this.req<{ delay: number }>('GET', `/proxies/${encodeURIComponent(name)}/delay?${qs}`, { timeoutMs: timeoutMs + 1200 });
    if (!r || typeof r.delay !== 'number' || r.delay <= 0) throw new ClashError(504, 'delay test failed');
    return r.delay;
  }

  /** Switch a selector group to a member. */
  async select(group: string, name: string): Promise<void> {
    await this.req('PUT', `/proxies/${encodeURIComponent(group)}`, { body: { name }, timeoutMs: 2500 });
  }

  async connections(): Promise<ConnectionsState> {
    const raw = await this.req<{ connections?: ClashConnectionRaw[]; uploadTotal?: number; downloadTotal?: number }>('GET', '/connections', { timeoutMs: 3000 });
    return {
      entries: (raw.connections ?? []).map(mapConnection),
      uploadTotal: Number(raw.uploadTotal ?? 0) || 0,
      downloadTotal: Number(raw.downloadTotal ?? 0) || 0,
      at: Date.now(),
    };
  }

  async closeConnection(id: string): Promise<void> {
    await this.req('DELETE', `/connections/${encodeURIComponent(id)}`, { timeoutMs: 2500 });
  }

  async closeAllConnections(): Promise<void> {
    await this.req('DELETE', '/connections', { timeoutMs: 2500 });
  }

  /** Subscribe to the 1 Hz traffic stream. Returns a close function; auto-reconnects until closed. */
  trafficStream(onSample: (up: number, down: number) => void, onState?: (connected: boolean) => void): () => void {
    let closed = false;
    let ws: WebSocket | null = null;
    let retry: NodeJS.Timeout | null = null;
    const connect = () => {
      if (closed) return;
      const url = this.base.replace(/^http/, 'ws') + '/traffic';
      try {
        ws = new WebSocket(url, { headers: { Authorization: `Bearer ${this.secret}` } });
      } catch {
        return;
      }
      ws.on('open', () => onState?.(true));
      ws.on('message', (data) => {
        try {
          const j = JSON.parse(String(data)) as { up?: number; down?: number };
          if (typeof j.up === 'number' && typeof j.down === 'number') onSample(j.up, j.down);
        } catch {
          /* ignore malformed frame */
        }
      });
      ws.on('close', () => {
        onState?.(false);
        ws = null;
        if (!closed) retry = setTimeout(connect, 1200);
      });
      ws.on('error', () => {
        try {
          ws?.terminate();
        } catch {
          /* ignore */
        }
      });
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    };
  }
}
