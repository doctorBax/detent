// Keep-alive latency probe ("Happ-style" ping) for the desktop core.
//
// One TCP/SOCKS5 connection + TLS handshake is opened to the probe URL (gstatic /generate_204);
// after the warm-up handshake, several HTTP/1.1 GET requests are sent over the SAME connection, so
// each sample costs ~1 RTT through the proxy instead of the 3–4 RTT of a cold Clash URL-test.
// Mirrors android/app/java/com/detent/app/ProbeRunner.java.
import net from 'node:net';
import tls from 'node:tls';

export interface KeepAliveOptions {
  /** Local sing-box mixed inbound port (SOCKS5). Omit/null to connect directly (e.g. TUN mode). */
  socksPort?: number | null;
  /** Total budget for connect + handshake + all samples. */
  timeoutMs?: number;
  samples?: number;
}

interface ProbeTarget {
  https: boolean;
  host: string;
  port: number;
  path: string;
  hostHeader: string;
}

export function parseProbeUrl(raw: string): ProbeTarget {
  const u = new URL(raw);
  const https = u.protocol === 'https:';
  if (!https && u.protocol !== 'http:') throw new Error(`unsupported probe url scheme: ${u.protocol}`);
  if (!u.hostname) throw new Error('probe url has no host');
  const port = u.port ? Number(u.port) : https ? 443 : 80;
  const path = `${u.pathname || '/'}${u.search || ''}`;
  const hostHeader = port === (https ? 443 : 80) ? u.hostname : `${u.hostname}:${port}`;
  return { https, host: u.hostname, port, path, hostHeader };
}

/** Reads exactly n bytes from a paused net.Socket without consuming anything past n. */
function readN(sock: net.Socket, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      sock.off('readable', onReadable);
      sock.off('error', onError);
      sock.off('close', onClose);
      sock.off('end', onClose);
      sock.pause();
    };
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const attempt = () => {
      const b = sock.read(n);
      if (b && b.length === n) done(() => resolve(b));
    };
    const onReadable = () => attempt();
    const onError = (e: Error) => done(() => reject(e));
    const onClose = () => done(() => reject(new Error('socket closed')));
    sock.on('readable', onReadable);
    sock.on('error', onError);
    sock.on('close', onClose);
    sock.on('end', onClose);
    sock.pause();
    attempt();
  });
}

function connectSocket(opts: { host: string; port: number }, deadline: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: opts.host, port: opts.port });
    const left = Math.max(1, deadline - Date.now());
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('connect timeout'));
    }, left);
    sock.once('connect', () => {
      clearTimeout(timer);
      sock.setNoDelay(true);
      sock.pause();
      resolve(sock);
    });
    sock.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/** SOCKS5 CONNECT (no-auth, domain-name target) through sing-box's mixed inbound. */
async function socks5Connect(sock: net.Socket, host: string, port: number): Promise<void> {
  sock.write(Buffer.from([0x05, 0x01, 0x00]));
  const greet = await readN(sock, 2);
  if (greet[0] !== 0x05 || greet[1] !== 0x00) throw new Error(`socks5 auth rejected (${greet[1]})`);
  const hb = Buffer.from(host, 'utf8');
  if (hb.length > 255) throw new Error('host too long');
  const head = Buffer.alloc(7 + hb.length);
  head[0] = 0x05;
  head[1] = 0x01;
  head[2] = 0x00;
  head[3] = 0x03;
  head[4] = hb.length;
  hb.copy(head, 5);
  head.writeUInt16BE(port, 5 + hb.length);
  sock.write(head);
  const rep = await readN(sock, 4);
  if (rep[0] !== 0x05) throw new Error('socks5 bad version');
  if (rep[1] !== 0x00) throw new Error(`socks5 connect failed (${rep[1]})`);
  const atyp = rep[3];
  if (atyp === 0x01) await readN(sock, 6);
  else if (atyp === 0x04) await readN(sock, 18);
  else if (atyp === 0x03) {
    const l = await readN(sock, 1);
    await readN(sock, l[0] + 2);
  } else {
    throw new Error(`socks5 bad atyp ${atyp}`);
  }
}

function startTls(sock: net.Socket, host: string, deadline: number): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const t = tls.connect({ socket: sock, servername: host });
    const left = Math.max(1, deadline - Date.now());
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      t.destroy(new Error('tls timeout'));
      reject(new Error('tls timeout'));
    }, left);
    t.once('secureConnect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(t);
    });
    t.once('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
  });
}

/** Buffered reader over an already-flowing socket (TLS stream for the keep-alive requests). */
class StreamBuffer {
  private buf: Buffer = Buffer.alloc(0);
  private ended = false;
  private error: Error | null = null;
  private wake: (() => void) | null = null;

  constructor(sock: net.Socket) {
    sock.on('data', (d: Buffer) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
      this.wake?.();
    });
    sock.on('error', (e: Error) => {
      this.error = e;
      this.wake?.();
    });
    sock.on('close', () => {
      this.ended = true;
      this.wake?.();
    });
  }

  private waitMore(deadline: number): Promise<void> {
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.reject(new Error('connection closed'));
    const left = deadline - Date.now();
    if (left <= 0) return Promise.reject(new Error('timeout'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.wake = null;
        reject(new Error('timeout'));
      }, left);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  /** Waits for a complete header block, removes it from the buffer and returns it as text. */
  async readHead(deadline: number): Promise<string> {
    for (;;) {
      const idx = this.buf.indexOf('\r\n\r\n');
      if (idx >= 0) {
        const head = this.buf.subarray(0, idx).toString('latin1');
        this.buf = this.buf.subarray(idx + 4);
        return head;
      }
      await this.waitMore(deadline);
    }
  }

  async consume(n: number, deadline: number): Promise<void> {
    while (this.buf.length < n) await this.waitMore(deadline);
    this.buf = this.buf.subarray(n);
  }

  private async ensure(n: number, deadline: number): Promise<void> {
    while (this.buf.length < n) await this.waitMore(deadline);
  }

  async consumeChunked(deadline: number): Promise<void> {
    // Drop headers (already parsed by caller) is handled before this call.
    for (;;) {
      let idx = this.buf.indexOf('\r\n');
      while (idx < 0) {
        await this.waitMore(deadline);
        idx = this.buf.indexOf('\r\n');
      }
      const line = this.buf.subarray(0, idx).toString('latin1').split(';')[0].trim();
      const size = parseInt(line, 16);
      if (Number.isNaN(size)) throw new Error(`bad chunk size: ${line}`);
      this.buf = this.buf.subarray(idx + 2);
      if (size <= 0) {
        // Trailers until an empty line.
        for (;;) {
          const t = this.buf.indexOf('\r\n');
          if (t < 0) {
            await this.waitMore(deadline);
            continue;
          }
          this.buf = this.buf.subarray(t + 2);
          if (t === 0) return;
        }
      }
      await this.ensure(size + 2, deadline);
      this.buf = this.buf.subarray(size + 2);
    }
  }
}

interface ParsedHead {
  code: number;
  contentLength: number;
  chunked: boolean;
  close: boolean;
}

function parseHead(raw: string): ParsedHead {
  const lines = raw.split('\r\n');
  const m = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0] ?? '');
  if (!m) throw new Error(`bad status line: ${lines[0] ?? ''}`);
  const code = Number(m[1]);
  let contentLength = -1;
  let chunked = false;
  let close = false;
  for (const line of lines.slice(1)) {
    const c = line.indexOf(':');
    if (c <= 0) continue;
    const k = line.slice(0, c).trim().toLowerCase();
    const v = line.slice(c + 1).trim().toLowerCase();
    if (k === 'content-length') contentLength = Number(v);
    else if (k === 'transfer-encoding' && v.includes('chunked')) chunked = true;
    else if (k === 'connection' && v.includes('close')) close = true;
  }
  return { code, contentLength, chunked, close };
}

/**
 * Measure keep-alive latency through the proxy (or directly when sockPort is null).
 * Returns the best request→response-headers time in milliseconds (>= 1).
 */
export async function keepAlivePing(opts: KeepAliveOptions, url: string, timeoutMs: number): Promise<number> {
  const target = parseProbeUrl(url);
  const samples = opts.samples ?? 3;
  const deadline = Date.now() + timeoutMs;
  const connectHost = opts.socksPort ? '127.0.0.1' : target.host;
  const connectPort = opts.socksPort ?? target.port;

  const sock = await connectSocket({ host: connectHost, port: connectPort }, deadline);
  let stream: net.Socket = sock;
  try {
    sock.setTimeout(Math.max(1, deadline - Date.now()), () => sock.destroy(new Error('timeout')));
    if (opts.socksPort) await socks5Connect(sock, target.host, target.port);
    if (target.https) {
      const tlsSock = await startTls(sock, target.host, deadline);
      tlsSock.setTimeout(Math.max(1, deadline - Date.now()), () => tlsSock.destroy(new Error('timeout')));
      stream = tlsSock;
    } else {
      sock.resume();
    }

    const reader = new StreamBuffer(stream);
    const req = Buffer.from(
      `GET ${target.path} HTTP/1.1\r\n` +
        `Host: ${target.hostHeader}\r\n` +
        `Connection: keep-alive\r\n` +
        'User-Agent: Detent/0.1\r\n' +
        'Accept: */*\r\n\r\n',
      'ascii',
    );

    let best = Number.POSITIVE_INFINITY;
    let ok = 0;
    let serverClosed = false;
    for (let i = 0; i < samples && !serverClosed; i++) {
      if (Date.now() >= deadline) throw new Error('timeout');
      const t0 = process.hrtime.bigint();
      await new Promise<void>((resolve, reject) => {
        stream.write(req, (e) => (e ? reject(e) : resolve()));
      });
      const rawHead = await reader.readHead(deadline);
      const t1 = process.hrtime.bigint();
      const head = parseHead(rawHead);
      if (head.code < 200 || head.code >= 400) throw new Error(`HTTP ${head.code}`);
      const ms = Math.max(1, Math.round(Number(t1 - t0) / 1e6));
      if (ms < best) best = ms;
      ok++;

      const noBody = head.code === 204 || head.code === 304 || (head.code >= 100 && head.code < 200);
      if (!noBody) {
        if (head.chunked) await reader.consumeChunked(deadline);
        else if (head.contentLength > 0) await reader.consume(head.contentLength, deadline);
        else if (head.contentLength < 0) serverClosed = true;
      }
      if (head.close) serverClosed = true;
    }
    if (ok === 0) throw new Error('no samples');
    return best;
  } finally {
    try {
      stream.destroy();
    } catch {
      /* ignore */
    }
    try {
      sock.destroy();
    } catch {
      /* ignore */
    }
  }
}
