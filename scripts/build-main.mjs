import { build } from 'esbuild';
import { rmSync, mkdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');

rmSync('dist/main', { recursive: true, force: true });
rmSync('dist/preload', { recursive: true, force: true });
mkdirSync('dist/main', { recursive: true });
mkdirSync('dist/preload', { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: false,
  logLevel: 'info',
};

await build({
  ...common,
  entryPoints: ['electron/main.ts'],
  outfile: 'dist/main/index.cjs',
  external: ['electron'],
});

await build({
  ...common,
  entryPoints: ['electron/preload.ts'],
  outfile: 'dist/preload/index.cjs',
  external: ['electron'],
});
