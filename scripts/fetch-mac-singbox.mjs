#!/usr/bin/env node
// Downloads the official sing-box binaries for macOS (Apple Silicon + Intel) into
// resources/bin-darwin/ so electron-builder can bundle them into Detent.app (Resources/bin).
// Run on macOS/CI before `electron-builder --mac` (also works on Windows for staging/verification).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'resources', 'bin-darwin');
// Keep in sync with the Windows bundle (resources/bin/sing-box.exe).
const VERSION = '1.14.9';
const ARCHES = [
  { arch: 'arm64', release: 'arm64' },
  { arch: 'x64', release: 'amd64' },
];

const args = process.argv.slice(2);
let wanted = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--arch' && args[i + 1]) {
    wanted = new Set([args[++i]]);
  }
}
const targets = ARCHES.filter((a) => !wanted || wanted.has(a.arch));

function walk(dir, name, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, name, out);
    else if (ent.name === name) out.push(p);
  }
  return out;
}

fs.mkdirSync(OUT, { recursive: true });

for (const { arch, release } of targets) {
  const file = `sing-box-${VERSION}-darwin-${release}.tar.gz`;
  const url = `https://github.com/SagerNet/sing-box/releases/download/v${VERSION}/${file}`;
  console.log(`[mac-singbox] downloading ${file}`);
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'Detent-Build' } });
  if (!res.ok) throw new Error(`download failed (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024 * 1024) throw new Error(`unexpectedly small archive (${buf.length} bytes): ${url}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'detent-singbox-'));
  try {
    const archive = path.join(tmp, file);
    fs.writeFileSync(archive, buf);
    // Extract with cwd=tmp and a relative archive name so MSYS/Git-Bash tar on Windows does not
    // mistake the drive letter for a remote host.
    const r = spawnSync('tar', ['-xzf', file], { cwd: tmp, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`tar failed: ${(r.stderr || r.stdout || '').trim()}`);
    const found = walk(tmp, 'sing-box');
    if (!found.length) throw new Error('sing-box binary not found inside archive');
    const dest = path.join(OUT, `sing-box-${arch}`);
    fs.copyFileSync(found[0], dest);
    fs.chmodSync(dest, 0o755);
    console.log(`[mac-singbox] staged ${path.relative(ROOT, dest)} (${fs.statSync(dest).size} bytes)`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const lic = path.join(ROOT, 'resources', 'bin', 'LICENSE-sing-box.txt');
if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(OUT, 'LICENSE-sing-box.txt'));
console.log('[mac-singbox] done');
