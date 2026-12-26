/**
 * Gives the Electron app that `npm start` runs our name on macOS.
 *
 * The Dock and the first menu show the name in the running app's own
 * Info.plist, and `app.setName()` cannot change it. In development that app is
 * the stock one in node_modules, so it says "Electron". A packaged app gets its
 * name from its installer and never comes here.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, utimesSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

if (process.platform === 'darwin') {
  const { productName } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  // …/Electron.app/Contents/MacOS/Electron
  const contents = dirname(dirname(createRequire(import.meta.url)('electron')));
  const plist = join(contents, 'Info.plist');
  const plutil = (...args) => execFileSync('/usr/bin/plutil', args, { encoding: 'utf8' }).trim();

  const keys = ['CFBundleName', 'CFBundleDisplayName'];
  if (keys.some((key) => plutil('-extract', key, 'raw', '-o', '-', plist) !== productName)) {
    for (const key of keys) plutil('-replace', key, '-string', productName, plist);
    // macOS remembers an app's name until the app itself looks changed.
    const now = new Date();
    utimesSync(dirname(contents), now, now);
  }
}
