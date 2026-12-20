// electron-builder afterPack hook: ad-hoc sign the macOS .app so Apple Silicon will launch it
// (builds are unsigned/no Developer ID; users approve the first launch via Open Anyway).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  const binDir = path.join(appPath, 'Contents', 'Resources', 'bin');
  if (fs.existsSync(binDir)) {
    for (const name of fs.readdirSync(binDir)) {
      if (!name.startsWith('sing-box-')) continue;
      const bin = path.join(binDir, name);
      console.log(`[after-pack] ad-hoc signing ${bin}`);
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bin], { stdio: 'inherit' });
    }
  }
  console.log(`[after-pack] ad-hoc signing ${appPath}`);
  try {
    execFileSync('/usr/bin/xattr', ['-cr', appPath], { stdio: 'inherit' });
  } catch {
    /* best effort */
  }
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
