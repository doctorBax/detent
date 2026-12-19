// Browser shim for the tiny slice of `node:crypto` used by the shared profile parsers:
// createHash('sha1') + randomBytes(n).toString('hex').

function sha1Bytes(data: Uint8Array): Uint8Array {
  // SHA-1 (FIPS 180-4) — synchronous, needed because createHash().update().digest() is synchronous.
  const ml = data.length;
  const bitLen = ml * 8;
  const withPad = new Uint8Array((((ml + 9 + 63) >> 6) << 6));
  withPad.set(data);
  withPad[ml] = 0x80;
  const dv = new DataView(withPad.buffer);
  dv.setUint32(withPad.length - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(withPad.length - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < withPad.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = t;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0, false);
  odv.setUint32(4, h1, false);
  odv.setUint32(8, h2, false);
  odv.setUint32(12, h3, false);
  odv.setUint32(16, h4, false);
  return out;
}

function toHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

const nodeCryptoShim = {
  createHash(alg: string) {
    if (alg !== 'sha1') throw new Error(`unsupported hash ${alg}`);
    const chunks: Uint8Array[] = [];
    const api = {
      update(data: string | Uint8Array) {
        chunks.push(typeof data === 'string' ? new TextEncoder().encode(data) : data);
        return api;
      },
      digest(enc?: string) {
        let total = 0;
        for (const c of chunks) total += c.length;
        const all = new Uint8Array(total);
        let o = 0;
        for (const c of chunks) {
          all.set(c, o);
          o += c.length;
        }
        const d = sha1Bytes(all);
        return enc === 'hex' ? toHex(d) : d;
      },
    };
    return api;
  },
  randomBytes(n: number) {
    const a = new Uint8Array(n);
    (globalThis.crypto as Crypto).getRandomValues(a);
    return {
      toString(enc?: string) {
        return enc === 'hex' ? toHex(a) : String.fromCharCode(...a);
      },
    };
  },
};

export default nodeCryptoShim;
export const createHash = nodeCryptoShim.createHash;
export const randomBytes = nodeCryptoShim.randomBytes;
