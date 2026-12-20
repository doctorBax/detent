// Minimal fetch()-compatible client backed by macOS's built-in /usr/bin/curl.
// Used only as a last-resort fallback on macOS when both Node fetch and Electron net.fetch fail
// (e.g. unusual DNS/IPv6/TLS environments). Request options go through curl's config on stdin so
// subscription URLs and headers never appear in the process argument list.
import { spawn } from 'node:child_process';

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

export function curlFetch(input: string, init?: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (init?.signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const lines = [
      `url = ${cfgQuote(input)}`,
      'silent',
      'show-error',
      'dump-header = "-"',
      'connect-timeout = 15',
      'max-time = 35',
    ];
    for (const [k, v] of headerPairs(init)) lines.push(`header = ${cfgQuote(`${k}: ${v}`)}`);
    const args = ['-K', '-'];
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
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish(() => reject(new Error('curl timeout')));
    }, 40_000);
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      finish(() => reject(new Error(`curl: ${e.message}`)));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const msg = Buffer.concat(err).toString('utf8').trim() || `curl exit ${code}`;
        finish(() => reject(new Error(msg)));
        return;
      }
      try {
        const all = Buffer.concat(out);
        // Headers are emitted first (dump-header = "-"), terminated by an empty line.
        let sep = all.indexOf(Buffer.from('\r\n\r\n'));
        let sepLen = 4;
        if (sep < 0) {
          sep = all.indexOf(Buffer.from('\n\n'));
          sepLen = 2;
        }
        if (sep < 0) throw new Error('curl: malformed response');
        const rawHead = all.subarray(0, sep).toString('utf8');
        const body = all.subarray(sep + sepLen);
        const headLines = rawHead.split(/\r?\n/).filter(Boolean);
        // Skip interim 1xx blocks if curl ever emits them; the last status line is the response.
        let statusIdx = 0;
        for (let i = 0; i < headLines.length; i++) {
          if (/^HTTP\/\d(?:\.\d)?\s+\d{3}/i.test(headLines[i])) statusIdx = i;
        }
        const m = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/i.exec(headLines[statusIdx] ?? '');
        if (!m) throw new Error('curl: missing status line');
        const status = parseInt(m[1], 10);
        const headers = new Headers();
        for (let i = statusIdx + 1; i < headLines.length; i++) {
          const line = headLines[i];
          const colon = line.indexOf(':');
          if (colon <= 0) continue;
          headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
        }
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
