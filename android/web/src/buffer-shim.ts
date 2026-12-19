// Minimal `Buffer` for the WebView bundle — only what the shared parsers (links.ts, subscription.ts) use:
// Buffer.from(str, 'base64'), Buffer.from(str), Buffer.from(u8), Buffer.alloc(n), Buffer.concat(list, total),
// and .toString('utf8').

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function b64ToBytes(s: string): Uint8Array {
  s = s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
  while (s.length % 4) s += '=';
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let p = 0;
  for (let i = 0; i < s.length; i += 4) {
    const c2 = s[i + 2] === '=' ? 0 : B64.indexOf(s[i + 2]);
    const c3 = s[i + 3] === '=' ? 0 : B64.indexOf(s[i + 3]);
    const n = (B64.indexOf(s[i]) << 18) | (B64.indexOf(s[i + 1]) << 12) | (c2 << 6) | c3;
    if (p < out.length) out[p++] = (n >> 16) & 255;
    if (p < out.length) out[p++] = (n >> 8) & 255;
    if (p < out.length) out[p++] = n & 255;
  }
  return out;
}

class FakeBuffer extends Uint8Array {
  toString(_enc?: string): string {
    return new TextDecoder().decode(this);
  }
}

const BufferShim = {
  from(input: string | Uint8Array | ArrayBuffer, enc?: string): FakeBuffer {
    if (typeof input === 'string') {
      return enc === 'base64' ? new FakeBuffer(b64ToBytes(input)) : new FakeBuffer(new TextEncoder().encode(input));
    }
    if (input instanceof Uint8Array) return new FakeBuffer(input);
    return new FakeBuffer(new Uint8Array(input));
  },
  alloc(n: number): FakeBuffer {
    return new FakeBuffer(n);
  },
  concat(list: Uint8Array[], total?: number): FakeBuffer {
    let len = 0;
    for (const l of list) len += l.length;
    const out = new FakeBuffer(total ?? len);
    let o = 0;
    for (const l of list) {
      out.set(l, o);
      o += l.length;
    }
    return out;
  },
  isBuffer(x: unknown): boolean {
    return x instanceof Uint8Array && typeof (x as FakeBuffer).toString === 'function';
  },
};

(globalThis as unknown as { Buffer: typeof BufferShim }).Buffer = BufferShim;
export default BufferShim;
