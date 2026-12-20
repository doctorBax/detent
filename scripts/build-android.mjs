#!/usr/bin/env node
// Builds the Detent Android APK without Gradle:
//   esbuild (shared TS parsers/config builder -> WebView bundle) -> aapt2 -> javac -> d8 -> zip append -> zipalign -> apksigner
//
// Requirements (see android/README.md):
//   - JDK 17 (JAVA_HOME), Android SDK build-tools + platform (ANDROID_HOME)
//   - android/libs/libbox.aar   (sing-box v1.14.9 experimental/libbox built with gomobile)
//
// Output: release/Detent-android-<version>.apk
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ANDROID = path.join(ROOT, 'android');
const APP = path.join(ANDROID, 'app');
const BUILD = path.join(ANDROID, 'build');
const RELEASE = path.join(ROOT, 'release');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const VERSION_CODE = 7;

const SDK = process.env.ANDROID_HOME || 'C:\\PROJECTS\\_tc\\android-sdk';
const JAVA_HOME = process.env.JAVA_HOME || 'C:\\PROJECTS\\_tc\\jdk\\jdk-17.0.21.1+2';
const BUILD_TOOLS_DIR = path.join(SDK, 'build-tools');
const BUILD_TOOLS = fs.existsSync(BUILD_TOOLS_DIR)
  ? path.join(BUILD_TOOLS_DIR, fs.readdirSync(BUILD_TOOLS_DIR).sort().reverse()[0])
  : '';
const PLATFORMS_DIR = path.join(SDK, 'platforms');
const ANDROID_JAR = fs.existsSync(PLATFORMS_DIR) ? path.join(PLATFORMS_DIR, fs.readdirSync(PLATFORMS_DIR).sort().reverse()[0], 'android.jar') : '';
const AAPT2 = path.join(BUILD_TOOLS, 'aapt2.exe');
const ZIPALIGN = path.join(BUILD_TOOLS, 'zipalign.exe');
const D8_JAR = path.join(BUILD_TOOLS, 'lib', 'd8.jar');
const APKSIGNER_JAR = path.join(BUILD_TOOLS, 'lib', 'apksigner.jar');
const JAVA = path.join(JAVA_HOME, 'bin', 'java.exe');
const JAVAC = path.join(JAVA_HOME, 'bin', 'javac.exe');
const JAR = path.join(JAVA_HOME, 'bin', 'jar.exe');
const KEYTOOL = path.join(JAVA_HOME, 'bin', 'keytool.exe');
const SYS_TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const AAR = path.join(ANDROID, 'libs', 'libbox.aar');
const KEYSTORE = path.join(ANDROID, 'keystore', 'detent.jks');
const KS_PASS = 'detent123';
const KS_ALIAS = 'detent';

const log = (...a) => console.log('[android]', ...a);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0) {
    console.error(`\n$ ${cmd} ${args.join(' ')}`);
    if (r.stdout) console.error(r.stdout.slice(-6000));
    if (r.stderr) console.error(r.stderr.slice(-6000));
    throw new Error(`command failed (${r.status}): ${path.basename(cmd)}`);
  }
  return r;
}

function checkToolchain() {
  for (const [label, p] of [
    ['JAVA_HOME/bin/java.exe', JAVA],
    ['javac', JAVAC],
    ['ANDROID_HOME/build-tools/aapt2.exe', AAPT2],
    ['build-tools/zipalign.exe', ZIPALIGN],
    ['build-tools/lib/d8.jar', D8_JAR],
    ['build-tools/lib/apksigner.jar', APKSIGNER_JAR],
    ['platforms/android-XX/android.jar', ANDROID_JAR],
    ['android/libs/libbox.aar', AAR],
  ]) {
    if (!p || !fs.existsSync(p)) throw new Error(`missing toolchain file: ${label} (${p})`);
  }
}

// ------------------------------------------------------------------ zip helpers (append STORED/DEFLATED entries to an APK)

function makeZipEntry(name, data, deflate) {
  const nameBuf = Buffer.from(name, 'utf8');
  const body = deflate ? zlib.deflateRawSync(data, { level: 9 }) : data;
  const method = deflate ? 8 : 0;
  const crc = zlib.crc32(data) >>> 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0x0800, 6); // UTF-8 names
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(0, 10); // time
  local.writeUInt16LE(0x21, 12); // date 1980-01-01
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  return { nameBuf, body, local, crc, method, size: data.length };
}

function appendEntries(baseApk, entries) {
  const buf = fs.readFileSync(baseApk);
  // find EOCD
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found in base apk');
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const commentLen = buf.readUInt16LE(eocd + 20);
  if (cdOffset + cdSize !== eocd) throw new Error('unexpected APK layout (signing block?)');
  const dataPart = buf.subarray(0, cdOffset);
  const oldCd = buf.subarray(cdOffset, cdOffset + cdSize);
  const comment = buf.subarray(eocd + 22, eocd + 22 + commentLen);

  const parts = [dataPart];
  let offset = cdOffset;
  const cdParts = [oldCd];
  for (const [name, data, deflate] of entries) {
    const e = makeZipEntry(name, data, deflate);
    const localOff = offset;
    parts.push(e.local, e.nameBuf, e.body);
    offset += e.local.length + e.nameBuf.length + e.body.length;
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4); // version made by (unix, 3.0)
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(e.crc, 16);
    cd.writeUInt32LE(e.body.length, 20);
    cd.writeUInt32LE(e.size, 24);
    cd.writeUInt16LE(e.nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk
    cd.writeUInt16LE(0, 36); // internal attr
    cd.writeUInt32LE(0, 38); // external attr
    cd.writeUInt32LE(localOff, 42);
    cdParts.push(cd, e.nameBuf);
  }
  const newCd = Buffer.concat(cdParts);
  const newEocd = Buffer.alloc(22);
  newEocd.writeUInt32LE(0x06054b50, 0);
  newEocd.writeUInt16LE(0, 4);
  newEocd.writeUInt16LE(0, 6);
  newEocd.writeUInt16LE(total + entries.length, 8);
  newEocd.writeUInt16LE(total + entries.length, 10);
  newEocd.writeUInt32LE(newCd.length, 12);
  newEocd.writeUInt32LE(offset, 16);
  newEocd.writeUInt16LE(commentLen, 20);
  return Buffer.concat([...parts, newCd, newEocd, comment]);
}

// ------------------------------------------------------------------ main

async function main() {
  checkToolchain();
  fs.rmSync(BUILD, { recursive: true, force: true });
  fs.mkdirSync(BUILD, { recursive: true });
  fs.mkdirSync(RELEASE, { recursive: true });
  const env = { ...process.env, JAVA_HOME };

  // 1. Web bundle — the exact same React UI as the desktop app (src/App.tsx + styles) plus the
  //    Android DetentBridge adapter (android/web/src/bridge.ts) and the shared parsers/config builder.
  log('esbuild web bundle');
  const webOut = path.join(BUILD, 'web');
  await build({
    entryPoints: [path.join(ANDROID, 'web', 'src', 'main.tsx')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    outdir: webOut,
    entryNames: 'app',
    assetNames: 'assets/[name]-[hash]',
    jsx: 'automatic',
    loader: { '.ttf': 'file' },
    alias: {
      'node:crypto': path.join(ANDROID, 'web', 'src', 'node-crypto-shim.ts'),
      '@shared': path.join(ROOT, 'shared'),
      '@': path.join(ROOT, 'src'),
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
  });

  // 2. Stage assets/web (html, app.js, app.css, emitted font assets, flags)
  const assetsWeb = path.join(BUILD, 'assets', 'web');
  fs.mkdirSync(path.join(assetsWeb, 'flags'), { recursive: true });
  fs.copyFileSync(path.join(ANDROID, 'web', 'index.html'), path.join(assetsWeb, 'index.html'));
  for (const f of fs.readdirSync(webOut)) {
    const src = path.join(webOut, f);
    const dst = path.join(assetsWeb, f);
    if (fs.statSync(src).isDirectory()) fs.cpSync(src, dst, { recursive: true });
    else fs.copyFileSync(src, dst);
  }
  const flagsDir = path.join(ROOT, 'public', 'flags');
  let flagCount = 0;
  for (const f of fs.readdirSync(flagsDir)) {
    if (f.endsWith('.svg')) {
      fs.copyFileSync(path.join(flagsDir, f), path.join(assetsWeb, 'flags', f));
      flagCount++;
    }
  }
  log(`assets staged (${flagCount} flags)`);

  // 3. aapt2 compile + link
  log('aapt2 compile');
  const resZip = path.join(BUILD, 'res.zip');
  run(AAPT2, ['compile', '--dir', path.join(APP, 'res'), '-o', resZip]);
  log('aapt2 link');
  const baseApk = path.join(BUILD, 'base.apk');
  const genDir = path.join(BUILD, 'gen');
  fs.mkdirSync(genDir, { recursive: true });
  // NOTE: assets are NOT passed via `aapt2 link -A`: on Windows aapt2 stores some asset names with
  // backslashes, which breaks AssetManager lookups (web/app.js). They are appended below with '/'.
  run(AAPT2, [
    'link',
    '-o', baseApk,
    '-I', ANDROID_JAR,
    '--manifest', path.join(APP, 'AndroidManifest.xml'),
    '-R', resZip,
    '--java', genDir,
    '--min-sdk-version', '24',
    '--target-sdk-version', '34',
    '--version-code', String(VERSION_CODE),
    '--version-name', VERSION,
    '--auto-add-overlay',
  ]);

  // 4. libbox classes.jar out of the AAR
  const aarDir = path.join(BUILD, 'aar');
  fs.mkdirSync(aarDir, { recursive: true });
  run(SYS_TAR, ['-xf', AAR, '-C', aarDir, 'classes.jar', 'jni']);
  const libboxClasses = path.join(aarDir, 'classes.jar');

  // 5. javac
  log('javac');
  const javaFiles = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.java')) javaFiles.push(p);
    }
  };
  walk(path.join(APP, 'java'));
  walk(genDir);
  const sourcesTxt = path.join(BUILD, 'sources.txt');
  fs.writeFileSync(sourcesTxt, javaFiles.map((f) => `"${f.replace(/\\/g, '/')}"`).join('\n'));
  const objDir = path.join(BUILD, 'obj');
  fs.mkdirSync(objDir, { recursive: true });
  run(JAVAC, [
    '-encoding', 'UTF-8',
    '-source', '17',
    '-target', '17',
    '-Xlint:-options',
    '-classpath', `${ANDROID_JAR};${libboxClasses}`,
    '-d', objDir,
    `@${sourcesTxt}`,
  ], { env });
  run(JAR, ['--create', '--file', path.join(BUILD, 'app-classes.jar'), '-C', objDir, '.'], { env });

  // 6. d8 -> classes.dex
  log('d8');
  const dexDir = path.join(BUILD, 'dex');
  fs.mkdirSync(dexDir, { recursive: true });
  run(JAVA, [
    '-Xmx2g',
    '-cp', D8_JAR,
    'com.android.tools.r8.D8',
    '--release',
    '--min-api', '24',
    '--lib', ANDROID_JAR,
    '--output', dexDir,
    path.join(BUILD, 'app-classes.jar'),
    libboxClasses,
  ], { env });
  const dexFile = path.join(dexDir, 'classes.dex');
  if (!fs.existsSync(dexFile)) throw new Error('d8 produced no classes.dex');

  // 7. append dex + native libs
  log('packaging');
  const jni = path.join(aarDir, 'jni');
  const unsigned = path.join(BUILD, 'unsigned.apk');
  const assetEntries = [];
  const walkAssets = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkAssets(abs, name);
      else assetEntries.push([`assets/web/${name}`, fs.readFileSync(abs), true]);
    }
  };
  walkAssets(assetsWeb, '');
  const apk = appendEntries(baseApk, [
    ['classes.dex', fs.readFileSync(dexFile), true],
    ['lib/arm64-v8a/libbox.so', fs.readFileSync(path.join(jni, 'arm64-v8a', 'libbox.so')), true],
    ['lib/armeabi-v7a/libbox.so', fs.readFileSync(path.join(jni, 'armeabi-v7a', 'libbox.so')), true],
    ...assetEntries,
  ]);
  fs.writeFileSync(unsigned, apk);

  // 8. zipalign
  log('zipalign');
  const aligned = path.join(BUILD, 'aligned.apk');
  run(ZIPALIGN, ['-f', '4', unsigned, aligned]);

  // 9. keystore + sign
  if (!fs.existsSync(KEYSTORE)) {
    log('generating signing key');
    fs.mkdirSync(path.dirname(KEYSTORE), { recursive: true });
    run(KEYTOOL, [
      '-genkeypair', '-keystore', KEYSTORE, '-alias', KS_ALIAS, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
      '-storepass', KS_PASS, '-keypass', KS_PASS, '-dname', 'CN=Detent, O=Detent, C=RU',
    ], { env });
  }
  const outApk = path.join(RELEASE, `Detent-android-${VERSION}.apk`);
  log('apksigner sign');
  run(JAVA, [
    '-jar', APKSIGNER_JAR, 'sign',
    '--ks', KEYSTORE, '--ks-key-alias', KS_ALIAS, '--ks-pass', `pass:${KS_PASS}`, '--key-pass', `pass:${KS_PASS}`,
    '--min-sdk-version', '24',
    '--out', outApk,
    aligned,
  ], { env });

  log('apksigner verify');
  const v = run(JAVA, ['-jar', APKSIGNER_JAR, 'verify', '--verbose', '--print-certs', outApk], { env });
  console.log(v.stdout.split('\n').filter((l) => /Verifies|Verified using|Signer #1 certificate DN|SHA-256 digest/.test(l)).join('\n'));
  const badging = run(AAPT2, ['dump', 'badging', outApk]);
  console.log(badging.stdout.split('\n').filter((l) => /^package:|^sdkVersion|^targetSdkVersion|^application-label:|^native-code:|uses-permission: name='android.permission.(INTERNET|BIND_VPN_SERVICE)/.test(l)).join('\n'));
  const size = fs.statSync(outApk).size;
  log(`done: ${path.relative(ROOT, outApk)} (${(size / 1048576).toFixed(1)} MB)`);
}

main().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
