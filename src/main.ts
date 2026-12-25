import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, type Session, session, shell } from 'electron';
import { FoxServer } from './fox-server.ts';
import { destinationOf } from './navigation.ts';
import { runtimePaths } from './runtime-paths.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Installed builds keep the runtime beside the app's code (stage 4).
const paths = runtimePaths(app.isPackaged ? join(process.resourcesPath, 'runtime') : join(root, 'runtime'));

let server: FoxServer | undefined;
let quitting = false;

const web = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
} as const;

const allWindows = () => BrowserWindow.getAllWindows();

function openLog(): (text: string) => void {
  const folder = app.getPath('logs');
  mkdirSync(folder, { recursive: true });
  // One file per start, so it cannot grow for ever.
  const file = createWriteStream(join(folder, 'fox-server.log'), { flags: 'w', mode: 0o600 });
  file.on('error', () => {});
  return (text) => void file.write(`${text}\n`);
}

/** Fox's own pages may copy to the clipboard and go full screen. Nothing else is granted. */
function limitPermissions(ses: Session, origin: string): void {
  const allowed = new Set(['clipboard-sanitized-write', 'clipboard-read', 'fullscreen']);
  const ours = (url: string) => destinationOf(url, origin) === 'app';
  ses.setPermissionRequestHandler((_web, permission, answer, details) =>
    answer(allowed.has(permission) && ours(details.requestingUrl))
  );
  ses.setPermissionCheckHandler((_web, permission, from) => allowed.has(permission) && ours(from));
}

function guardNavigation(origin: string): void {
  /** Whether the window itself may go there; otherwise deal with it. */
  const mayOpen = (target: string): boolean => {
    const where = destinationOf(target, origin);
    if (where === 'app') return true;
    if (where === 'browser') void shell.openExternal(target);
    if (where === 'browser-sign-in') {
      void dialog.showMessageBox({
        type: 'info',
        message: 'Sign in with your email and password',
        detail: 'Signing in with Google, Microsoft or GitHub does not work in the desktop app yet.',
      });
    }
    return false;
  };
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-navigate', (event) => {
      if (!mayOpen(event.url)) event.preventDefault();
    });
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame && !mayOpen(event.url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) =>
      mayOpen(url)
        ? { action: 'allow', overrideBrowserWindowOptions: { width: 1280, height: 840, webPreferences: web } }
        : { action: 'deny' }
    );
  });
}

async function openWindow(url: string): Promise<void> {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'Fox Schema',
    backgroundColor: '#020617',
    icon: join(root, 'resources', 'icon.png'),
    webPreferences: web,
  });
  await window.loadURL(url);
}

async function start(): Promise<void> {
  for (const file of [paths.node, paths.foxEntry]) {
    if (!existsSync(file)) throw new Error(`Part of the app is missing: ${file}`);
  }
  const port = Number(process.env.FOXSCHEMA_PORT) || undefined;
  server = await FoxServer.start(paths, openLog(), port);
  const { url } = server.address;
  const { origin } = new URL(url);
  limitPermissions(session.defaultSession, origin);
  guardNavigation(origin);

  server.onCrash((code) => {
    if (quitting) return;
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      message: 'Fox Schema stopped working',
      detail: `Its server ended unexpectedly (code ${code}). The log is in ${app.getPath('logs')}.`,
      buttons: ['Restart', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) app.relaunch();
    app.quit();
  });

  await openWindow(url);
  // The first address may hold a one-time link, so later windows use the plain one.
  app.on('activate', () => {
    if (allWindows().length === 0) void openWindow(origin);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = allWindows()[0];
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  // Wait for the server to close its databases before the app goes.
  app.on('will-quit', (event) => {
    if (!server?.owned || quitting) return;
    event.preventDefault();
    quitting = true;
    void server.stop().finally(() => app.quit());
  });
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      dialog.showErrorBox('Fox Schema could not start', error instanceof Error ? error.message : String(error));
      app.quit();
    });
}
