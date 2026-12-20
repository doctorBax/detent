// fetch()-compatible helper backed by Electron's ClientRequest (Chromium network stack).
// Used as the middle fallback on macOS: unlike Node's fetch it follows the system proxy/PAC and
// macOS keychain trust settings, and unlike net.fetch it supports `redirect: 'manual'` — Electron's
// net.fetch cancels manual redirects with "Redirect was cancelled" instead of returning the 3xx.
import { net } from 'electron';

function headersToRecord(h?: HeadersInit): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!h) return out;
  if (typeof Headers !== 'undefined' && h instanceof Headers) {
    h.forEach((v, k) => {
      const prev = out[k];
      if (prev === undefined) out[k] = v;
      else if (Array.isArray(prev)) prev.push(v);
      else out[k] = [prev, v];
    });
    return out;
  }
  if (Array.isArray(h)) {
    for (const [k, v] of h) {
      const key = String(k);
      const prev = out[key];
      if (prev === undefined) out[key] = String(v);
      else if (Array.isArray(prev)) prev.push(String(v));
      else out[key] = [prev, String(v)];
    }
    return out;
  }
  for (const [k, v] of Object.entries(h as Record<string, string>)) out[k] = String(v);
  return out;
}

function responseHeaders(input: Record<string, string | string[]>): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(input ?? {})) {
    if (Array.isArray(v)) {
      for (const x of v) {
        try {
          h.append(k, String(x));
        } catch {
          /* skip malformed header names */
        }
      }
    } else if (v != null) {
      try {
        h.append(k, String(v));
      } catch {
        /* ignore */
      }
    }
  }
  return h;
}

export function netRequestFetch(input: string, init?: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const signal = init?.signal ?? null;
    if (signal?.aborted) {
      const reason = signal.reason;
      reject(reason instanceof Error ? reason : new Error('aborted'));
      return;
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    const redirectMode = init?.redirect === 'manual' ? 'manual' : init?.redirect === 'error' ? 'error' : 'follow';
    const headers = headersToRecord(init?.headers);
    for (const k of Object.keys(headers)) {
      // Chromium sets Accept-Encoding itself and decodes the response; forwarding an explicit
      // accept-encoding (e.g. happ's `gzip`) can bypass its decoder and yield raw compressed bytes.
      if (k.toLowerCase() === 'accept-encoding') delete headers[k];
    }
    let req: ReturnType<typeof net.request> | null = null;
    let settled = false;
    let onAbort: (() => void) | null = null;
    const cleanup = () => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(e instanceof Error ? e : new Error(String(e)));
    };
    const succeed = (res: Response) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };
    if (signal) {
      onAbort = () => {
        try {
          req?.abort();
        } catch {
          /* ignore */
        }
        const reason = signal.reason;
        fail(reason instanceof Error ? reason : new Error('aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      req = net.request({
        url: input,
        method,
        redirect: redirectMode,
        credentials: 'omit',
        useSessionCookies: false,
        headers,
      });
    } catch (e) {
      fail(e);
      return;
    }
    req.on('redirect', (statusCode, _method, redirectUrl, redirectHeaders) => {
      if (settled) return;
      if (redirectMode !== 'manual') {
        try {
          req?.followRedirect();
        } catch (e) {
          fail(e);
        }
        return;
      }
      const h = responseHeaders(redirectHeaders);
      if (!h.has('location') && redirectUrl) h.set('location', redirectUrl);
      // Not calling followRedirect() tells Chromium to stop here. Return the raw 3xx so the
      // subscription redirect loop can re-validate each hop and strip identity headers.
      try {
        succeed(new Response(null, { status: statusCode, headers: h }));
      } catch (e) {
        fail(e);
      }
    });
    req.on('response', (response) => {
      const status = response.statusCode;
      const h = responseHeaders(response.headers);
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        if (!settled) chunks.push(Buffer.from(chunk));
      });
      response.on('end', () => {
        if (settled) return;
        const noBody = status === 204 || status === 205 || status === 304 || status === 101;
        try {
          // Chromium decodes compressed bodies itself; drop stale length/encoding metadata.
          h.delete('content-encoding');
          h.delete('content-length');
          const body = noBody ? null : new Uint8Array(Buffer.concat(chunks));
          succeed(new Response(body, { status, headers: h }));
        } catch (e) {
          fail(e);
        }
      });
      response.on('error', (e) => fail(e));
      response.on('aborted', () => fail(new Error('net request aborted')));
    });
    req.on('error', (e) => fail(e));
    req.on('abort', () => fail(new Error('net request aborted')));
    try {
      let body: string | Buffer | undefined;
      const rawBody = init?.body;
      if (typeof rawBody === 'string') body = rawBody;
      else if (Buffer.isBuffer(rawBody)) body = rawBody;
      else if (rawBody instanceof Uint8Array) body = Buffer.from(rawBody);
      else if (rawBody instanceof ArrayBuffer) body = Buffer.from(rawBody);
      else if (ArrayBuffer.isView(rawBody)) body = Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
      req.end(body);
    } catch (e) {
      fail(e);
    }
  });
}
