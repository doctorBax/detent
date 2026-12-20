// Minimal fetch()-compatible client backed by macOS's built-in /usr/bin/curl.
// Used only as a last-resort fallback on macOS when both Node fetch and Electron's network stack
// fail (e.g. unusual DNS/IPv6/TLS environments). Request options go through curl's config on stdin
// so subscription URLs and headers never appear in the process argument list.
import { spawn } from 'node:child_process';

const MAX_FOLLOW_REDIRECTS = 8;
const CURL_SAFETY_TIMEOUT_MS = 185_000;
const CURL_MAX_TIME_S = 180;

function cfgQuote(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r|\n/g, ' ')}"`;
}

function headerPairs(init?: RequestInit): [string, string][] {
  const out: [string, string][] = [];
  const h = init?.headers;
  if (!h) return out;
  if (typeof Headers !== 'undefined' && h instanceof Headers) {
    h.forEach((v, k) => out.push([k, v]));
  } else if (Array.isArray(h)) {
    for (const [k, v] of h) out.push([String(k), String(v)]);
  } else {
    for (const [k, v] of Object.entries(h as Record<string, string>)) out.push([k, String(v)]);
  }
  return out;
}

/** Parse the concatenated header blocks curl dumps before the body (proxy CONNECT is suppressed). */
function parseCurlDump(all: Buffer): { status: number; headers: Headers; bodyStart: number } {
  const CRLF2 = Buffer.from('\r\n\r\n');
  const LF2 = Buffer.from('\n\n');
  const HTTP_START = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/i;
  let pos = 0;
  let status = 0;
  let headers: Headers | null = null;
  let bodyStart = -1;
  while (pos < all.length) {
    // Stop once the remaining bytes are the response body, not another header block.
    if (headers) {
      const peek = all.subarray(pos, Math.min(all.length, pos + 16)).toString('latin1');
      if (!HTTP_START.test(peek)) break;
      const httpLine = peek.split(/\r?\n/)[0] ?? '';
      if (!/^HTTP\/\d(?:\.\d)?\s+\d{3}/i.test(httpLine)) break;
    }
    let sep = all.indexOf(CRLF2, pos);
    let sepLen = 4;
    if (sep < 0) {
      sep = all.indexOf(LF2, pos);
      sepLen = 2;
    }
    if (sep < 0) break;
    // latin1 preserves raw header bytes (0..255) so undici's ByteString Headers never throws on
    // non-ASCII panel headers such as `profile-title: Привет` (fetch spec treats headers this way).
    const rawHead = all.subarray(pos, sep).toString('latin1');
    const headLines = rawHead.split(/\r?\n/).filter(Boolean);
    const m = HTTP_START.exec(headLines[0] ?? '');
    if (!m) break;
    const codeNum = parseInt(m[1], 10);
    if (codeNum >= 100 && codeNum < 200) {
      pos = sep + sepLen;
      continue;
    }
    const h = new Headers();
    for (let i = 1; i < headLines.length; i++) {
      const line = headLines[i];
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      try {
        h.append(name, value);
      } catch {
        /* skip malformed header names/values instead of failing the whole fetch */
      }
    }
    status = codeNum;
    headers = h;
    bodyStart = sep + sepLen;
    pos = bodyStart;
    // Without --location (manual redirect mode) the first final block is the response.
    // We can't know the mode here, so peek: if another HTTP status line follows immediately,
    // this was an interim/redirect block (or a 1xx) and the loop continues with it.
  }
  if (bodyStart < 0 || !headers || status < 200 || status > 599) throw new Error('malformed response');
  return { status, headers, bodyStart };
}

export function curlFetch(input: string, init?: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const signal = init?.signal ?? null;
    if (signal?.aborted) {
      const reason = signal.reason;
      reject(reason instanceof Error ? reason : new Error('aborted'));
      return;
    }
    const manualRedirect = init?.redirect === 'manual';
    const lines = [
      `url = ${cfgQuote(input)}`,
      'silent',
      'show-error',
      'dump-header = "-"',
      // Never include the proxy CONNECT response block in the dumped headers.
      'suppress-connect-headers',
      // Negotiate and transparently decode gzip/deflate/br/zstd bodies (we drop accept-encoding below).
      'compressed',
      'connect-timeout = 15',
      `max-time = ${CURL_MAX_TIME_S}`,
    ];
    if (!manualRedirect) {
      lines.push('location', `max-redirs = ${MAX_FOLLOW_REDIRECTS}`);
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET') lines.push(`request = ${cfgQuote(method)}`);
    const rawBody = init?.body;
    if (rawBody != null) {
      let text: string | null = null;
      if (typeof rawBody === 'string') text = rawBody;
      else if (Buffer.isBuffer(rawBody)) text = rawBody.toString('utf8');
      else if (rawBody instanceof Uint8Array) text = Buffer.from(rawBody).toString('utf8');
      if (text != null) lines.push(`data-binary = ${cfgQuote(text)}`);
    }
    for (const [k, v] of headerPairs(init)) {
      // Let --compressed set Accept-Encoding itself and decode the response; forwarding an explicit
      // `accept-encoding: gzip` without decoding would hand raw gzip bytes to the parser.
      if (k.toLowerCase() === 'accept-encoding') continue;
      lines.push(`header = ${cfgQuote(`${k}: ${v}`)}`);
    }
    // -q must be the first argument: ignore the user's ~/.curlrc so it cannot alter behaviour.
    const args = ['-q', '-K', '-'];
    let child;
    try {
      child = spawn('/usr/bin/curl', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let settled = false;
    let onAbort: (() => void) | null = null;
    const cleanup = () => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish(() => reject(new Error('curl timeout')));
    }, CURL_SAFETY_TIMEOUT_MS);
    if (signal) {
      onAbort = () => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        clearTimeout(timer);
        const reason = signal.reason;
        finish(() => reject(reason instanceof Error ? reason : new Error('aborted')));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      finish(() => reject(new Error(`curl: ${e.message}`)));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const raw = Buffer.concat(err).toString('utf8').trim();
        const first = raw.split(/\r?\n/).find((l) => l.trim())?.trim() || `curl exit ${code}`;
        finish(() => reject(new Error(first.replace(/^curl:\s*/i, ''))));
        return;
      }
      try {
        const all = Buffer.concat(out);
        const { status, headers, bodyStart } = parseCurlDump(all);
        // curl --compressed has already decoded the body; drop encoding/length metadata so it
        // never disagrees with the decoded payload.
        headers.delete('content-encoding');
        headers.delete('content-length');
        const body = all.subarray(bodyStart);
        const noBody = status === 204 || status === 304 || status === 205;
        const res = new Response(noBody ? null : new Uint8Array(body), { status, headers });
        finish(() => resolve(res));
      } catch (e) {
        finish(() => reject(e instanceof Error ? e : new Error(String(e))));
      }
    });
    try {
      child.stdin.end(lines.join('\n') + '\n');
    } catch {
      /* ignore */
    }
  });
}
