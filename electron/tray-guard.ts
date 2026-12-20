// Loads the optional native Win32 tray-menu guard (resources/bin/tray-menu-guard.node).
// Requiring the module installs an in-process window hook that pins Electron's views
// context-menu popup to the position it was created at, so shell replacements like
// MyDockFinder cannot yank the menu under their own top-bar icon.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

let loaded = false;
let active = false;

export function installTrayMenuGuard(binDir: string): boolean {
  if (loaded) return active;
  loaded = true;
  if (process.platform !== 'win32') return false;
  const file = path.join(binDir, 'tray-menu-guard.node');
  if (!fs.existsSync(file)) return false;
  try {
    const requireNative = createRequire(__filename);
    requireNative(file);
    active = true;
  } catch (e) {
    console.error('tray menu guard failed to load', e);
    active = false;
  }
  return active;
}
