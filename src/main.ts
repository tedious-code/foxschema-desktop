import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  type Session,
  session,
  shell,
  Tray,
  type WebContents,
} from 'electron';
import { type BackgroundWork, describeWork, hasWork, trayMenu } from './background.ts';
import { providerOf, signInThroughBrowser } from './browser-sign-in.ts';
import { FoxServer } from './fox-server.ts';
import { menuTemplate, textMenu } from './menu.ts';
import { destinationOf } from './navigation.ts';
import { movePageStorage } from './page-storage.ts';
import { runtimePaths } from './runtime-paths.ts';
import { type Bounds, besideBounds, reachableBounds, readSettings, type Settings, writeSettings } from './settings.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Installed builds keep the runtime beside the app's code (stage 4).
const paths = runtimePaths(app.isPackaged ? join(process.resourcesPath, 'runtime') : join(root, 'runtime'));
// A separate profile (the tests use one) keeps its own logs too.
if (app.commandLine.hasSwitch('user-data-dir')) app.setAppLogsPath(join(app.getPath('userData'), 'logs'));
const iconFile = join(root, 'resources', 'icon.png');
const settingsFile = join(app.getPath('userData'), 'window.json');

let server: FoxServer | undefined;
let settings: Settings = {};
let origin = '';
let quitting = false;
/** Really going: nothing may keep the app in the menu bar any more. */
let leaving = false;
/** The person chose to stop a query that keeps the server busy. */
let impatient = false;
/** The menu bar icon, only while workflows run without a window. */
let tray: Tray | undefined;
let workCheck: NodeJS.Timeout | undefined;

const web = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  // SQL is not prose, and Chromium would download dictionaries for it.
  spellcheck: false,
} as const;

const allWindows = () => BrowserWindow.getAllWindows();
const logFile = () => join(app.getPath('logs'), 'fox-server.log');

function openLog(): (text: string) => void {
  mkdirSync(dirname(logFile()), { recursive: true });
  // One file per start, so it cannot grow for ever.
  const file = createWriteStream(logFile(), { flags: 'w', mode: 0o600 });
  file.on('error', () => {});
  return (text) => void file.write(`${text}\n`);
}

/** Fox's own pages may copy to the clipboard and go full screen. Nothing else is granted. */
function limitPermissions(ses: Session): void {
  const allowed = new Set(['clipboard-sanitized-write', 'clipboard-read', 'fullscreen']);
  const ours = (url: string) => destinationOf(url, origin) === 'app';
  ses.setPermissionRequestHandler((_web, permission, answer, details) =>
    answer(allowed.has(permission) && ours(details.requestingUrl))
  );
  ses.setPermissionCheckHandler((_web, permission, from) => allowed.has(permission) && ours(from));
}

/** Exports: ask where to save, starting from the last folder used. */
function askWhereToSave(ses: Session): void {
  ses.on('will-download', (_event, item) => {
    const folder = settings.saveFolder && existsSync(settings.saveFolder) ? settings.saveFolder : app.getPath('downloads');
    // The page chooses the name, never the folder.
    item.setSaveDialogOptions({ defaultPath: join(folder, basename(item.getFilename())) });
    item.once('done', (_done, state) => {
      if (state === 'completed') {
        settings = { ...settings, saveFolder: dirname(item.getSavePath()) };
        writeSettings(settingsFile, settings);
        if (process.platform === 'darwin') app.dock?.downloadFinished(item.getSavePath());
      } else if (state === 'interrupted') {
        void dialog.showMessageBox({
          type: 'error',
          message: `“${item.getFilename()}” was not saved`,
          detail: 'Check that the folder can be written to and the disk is not full, then export it again.',
        });
      }
    });
  });
}

/** The page whose sign-in is under way, so a second click does not start another. */
const signingIn = new WeakSet<WebContents>();

/** When macOS last put this app in front. */
let inFrontSince = 0;
app.on('did-become-active', () => {
  inFrontSince = Date.now();
});

/**
 * Opens the person's browser so that it ends up in front. macOS is not done
 * putting an app in front when it says so: a browser opened in that moment is
 * covered again by this window, and Fox can ask for one as soon as it starts.
 */
async function openBrowserInFront(url: string): Promise<void> {
  const rest = inFrontSince + 1000 - Date.now();
  if (rest > 0) await new Promise((done) => setTimeout(done, rest));
  await shell.openExternal(url);
}

async function browserSignIn(contents: WebContents, provider: string): Promise<void> {
  const window = BrowserWindow.fromWebContents(contents);
  if (!window || !server || signingIn.has(contents)) return;
  if (!server.owned) {
    await dialog.showMessageBox(window, {
      type: 'info',
      message: 'Fox Schema is also running outside this app',
      detail:
        'Signing in with Google, Microsoft or GitHub needs the app to run Fox itself. Quit this app, run ' +
        '“foxschema stop” in a terminal, and open the app again. Or sign in with your email and password.',
    });
    return;
  }
  signingIn.add(contents);
  try {
    const next = await signInThroughBrowser(origin, server.signInKey, provider, {
      fetch: (url, init) => contents.session.fetch(url, init),
      openBrowser: openBrowserInFront,
      askToWait: async (signal) => {
        const { response } = await dialog.showMessageBox(window, {
          type: 'info',
          message: 'Finish signing in in your browser',
          detail: 'This window continues by itself once you are signed in.',
          buttons: ['Cancel', 'Open Browser Again'],
          defaultId: 1,
          cancelId: 0,
          signal,
        });
        return response === 1 ? 'open-again' : 'cancel';
      },
    });
    if (contents.isDestroyed()) return;
    await contents.loadURL(new URL(next, origin).href);
    if (window.isMinimized()) window.restore();
    window.show();
    app.focus({ steal: true });
  } catch (error) {
    if (!contents.isDestroyed()) {
      dialog.showErrorBox('Sign-in did not finish', error instanceof Error ? error.message : String(error));
    }
  } finally {
    signingIn.delete(contents);
  }
}

/** Whether the window itself may go there; otherwise deal with it. */
function mayOpen(contents: WebContents, target: string): boolean {
  const where = destinationOf(target, origin);
  if (where === 'app') return true;
  if (where === 'browser') void shell.openExternal(target);
  if (where === 'browser-sign-in') void browserSignIn(contents, providerOf(target));
  return false;
}

function guardPage(contents: WebContents): void {
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-navigate', (event) => {
    if (!mayOpen(contents, event.url)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    if (event.isMainFrame && !mayOpen(contents, event.url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) =>
    mayOpen(contents, url)
      ? { action: 'allow', overrideBrowserWindowOptions: { width: 1280, height: 840, webPreferences: web } }
      : { action: 'deny' }
  );
  contents.on('context-menu', (_event, context) => {
    const items = textMenu(context, (url) => clipboard.writeText(url));
    if (items.length) Menu.buildFromTemplate(items).popup();
  });

  // Electron otherwise refuses to close a page with unsaved changes, silently.
  contents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      message: 'Leave without saving?',
      detail: 'This window has changes that are not saved.',
      buttons: ['Stay', 'Leave'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) event.preventDefault();
    // Staying calls off a quit, so the next one asks again.
    else {
      leaving = false;
      staying = undefined;
    }
  });

  contents.on('render-process-gone', (_event, details) => {
    if (quitting || details.reason === 'clean-exit') return;
    void dialog
      .showMessageBox({
        type: 'error',
        message: 'This window stopped working',
        detail: `Reload it to continue. Changes that were not saved are lost. (${details.reason})`,
        buttons: ['Reload', 'Close'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (contents.isDestroyed()) return;
        if (response === 0) contents.reload();
        else BrowserWindow.fromWebContents(contents)?.destroy();
      });
  });
}

function quitCompletely(): void {
  leaving = true;
  app.quit();
}

/** Undefined when the server takes too long to answer: it is busy with a query. */
async function remainingWork(): Promise<BackgroundWork | undefined> {
  try {
    return (await server?.backgroundWork()) ?? { automatic: 0, running: 0 };
  } catch (error) {
    const busy = error instanceof Error && error.name === 'TimeoutError';
    return busy ? undefined : { automatic: 0, running: 0 };
  }
}

/** A long query inside the server keeps it from answering, and from stopping. */
async function askToStopQuery(): Promise<'quit' | 'cancel'> {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: 'Fox Schema is still working',
    detail:
      'A query is probably still running. Quitting now stops it, and changes it has not finished are undone by the ' +
      'database. Any workflow that is running or scheduled stops too, until you open Fox Schema again.',
    buttons: ['Keep Open', 'Quit Now'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response !== 1) return 'cancel';
  impatient = true;
  return 'quit';
}

/** The person is told once; after that the menu bar icon says it. */
async function askToKeepRunning(work: BackgroundWork): Promise<'keep' | 'quit' | 'cancel'> {
  if (settings.knowsBackground) return 'keep';
  const { response } = await dialog.showMessageBox({
    type: 'info',
    message: 'Keep your workflows running?',
    detail:
      `${describeWork(work)}. The windows close, and Fox Schema stays in the ` +
      `${process.platform === 'darwin' ? 'menu bar' : 'notification area'} until you choose “Quit Completely” there.`,
    buttons: ['Keep Running', 'Quit Completely', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  });
  if (response === 1) return 'quit';
  if (response !== 0) return 'cancel';
  settings = { ...settings, knowsBackground: true };
  writeSettings(settingsFile, settings);
  return 'keep';
}

let deciding = false;
/** The windows are closing to leave only the menu bar icon. */
let staying: BackgroundWork | undefined;
async function quitOrStay(): Promise<void> {
  if (deciding) return;
  deciding = true;
  try {
    const work = await remainingWork();
    const choice = !work ? await askToStopQuery() : hasWork(work) ? await askToKeepRunning(work) : 'quit';
    if (choice === 'quit') quitCompletely();
    // Closing the last window can be what started this: give it back.
    if (choice === 'cancel' && allWindows().length === 0) await openWindow(origin);
    if (choice !== 'keep' || !work) return;
    if (allWindows().length === 0) return stayInMenuBar(work);
    // Once the last one is closed: a window with unsaved changes may be kept open.
    staying = work;
    for (const window of allWindows()) window.close();
  } finally {
    deciding = false;
  }
}

function stayInMenuBar(work: BackgroundWork): void {
  staying = undefined;
  if (tray) return;
  const icon = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const size = 18 * scaleFactor;
    icon.addRepresentation({ scaleFactor, buffer: nativeImage.createFromPath(iconFile).resize({ width: size, height: size }).toPNG() });
  }
  tray = new Tray(icon);
  tray.setToolTip('Fox Schema: workflows are running');
  const show = (now: BackgroundWork) =>
    tray?.setContextMenu(Menu.buildFromTemplate(trayMenu(now, () => void openWindow(origin), quitCompletely)));
  show(work);
  app.dock?.hide();
  // Once a last run is over, there is nothing to stay for.
  workCheck = setInterval(() => {
    void server?.backgroundWork().then(
      (now) => (hasWork(now) ? show(now) : tray && !deciding && allWindows().length === 0 && quitCompletely()),
      () => {}
    );
  }, 30_000);
}

function leaveMenuBar(): void {
  clearInterval(workCheck);
  tray?.destroy();
  tray = undefined;
  void app.dock?.show().then(() => app.focus({ steal: true }));
}

function besidePlace(): Bounds | undefined {
  const front = BrowserWindow.getFocusedWindow() ?? allWindows()[0];
  if (!front) return undefined;
  const bounds = front.getNormalBounds();
  return besideBounds(bounds, screen.getDisplayMatching(bounds).workArea);
}

async function openWindow(url: string): Promise<void> {
  staying = undefined;
  if (tray) leaveMenuBar();
  const first = allWindows().length === 0;
  const place = first
    ? reachableBounds(
        settings.bounds,
        screen.getAllDisplays().map((display) => display.workArea)
      )
    : besidePlace();
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    ...place,
    minWidth: 900,
    minHeight: 600,
    title: 'Fox Schema',
    backgroundColor: '#020617',
    icon: iconFile,
    webPreferences: web,
  });
  if (first && settings.maximized) window.maximize();
  window.on('close', () => {
    settings = { ...settings, bounds: window.getNormalBounds(), maximized: window.isMaximized() };
    writeSettings(settingsFile, settings);
  });
  await window.loadURL(url);
}

function watchServer(current: FoxServer, log: (text: string) => void): void {
  const startedAt = Date.now();
  current.onCrash((code) => {
    if (quitting) return;
    void (async () => {
      const ask = () =>
        dialog.showMessageBox({
          type: 'error',
          message: 'Fox Schema stopped working',
          detail:
            `Its server ended unexpectedly (code ${code}). Restart it to continue: ` +
            'your windows stay open, but a query or workflow that was running has stopped.',
          buttons: ['Restart', 'Show Logs', 'Quit'],
          defaultId: 0,
          cancelId: 2,
        });
      // With no window there is no one to ask: bring the workflows back, but not over and over.
      const alone = tray !== undefined && Date.now() - startedAt > 60_000;
      let { response } = alone ? { response: 0 } : await ask();
      while (response === 1) {
        shell.showItemInFolder(logFile());
        ({ response } = await ask());
      }
      if (response === 2) {
        quitCompletely();
        return;
      }
      try {
        // The same port, so the open pages carry on.
        server = await FoxServer.start(paths, log, current.address.port);
        watchServer(server, log);
      } catch (error) {
        dialog.showErrorBox('Fox Schema could not restart', error instanceof Error ? error.message : String(error));
        quitCompletely();
      }
    })();
  });
}

async function start(): Promise<void> {
  for (const file of [paths.node, paths.foxEntry]) {
    if (!existsSync(file)) throw new Error(`Part of the app is missing: ${file}`);
  }
  // macOS takes a window's icon from the app itself; run from source, that is Electron's.
  if (!app.isPackaged) app.dock?.setIcon(iconFile);
  settings = readSettings(settingsFile);
  const log = openLog();
  server = await FoxServer.start(paths, log, Number(process.env.FOXSCHEMA_PORT) || undefined);
  const { url, version } = server.address;
  origin = new URL(url).origin;

  app.setAboutPanelOptions({
    applicationName: 'Fox Schema',
    applicationVersion: app.getVersion(),
    version: version ? `Fox Schema ${version}` : '',
    copyright: 'Apache-2.0 · foxschema.com',
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      menuTemplate(
        {
          newWindow: () => void openWindow(origin),
          openLink: (link) => void shell.openExternal(link),
          showLogs: () => shell.showItemInFolder(logFile()),
        },
        process.platform === 'darwin'
      )
    )
  );
  limitPermissions(session.defaultSession);
  askWhereToSave(session.defaultSession);
  app.on('web-contents-created', (_event, contents) => guardPage(contents));
  watchServer(server, log);
  // Staying would hold up a log-out or shutdown. One that is called off changes nothing.
  powerMonitor.on('shutdown', () => {
    leaving = true;
    setTimeout(() => (leaving = quitting), 60_000).unref();
  });

  if (settings.origin !== origin) {
    try {
      if (settings.origin) await movePageStorage(session.defaultSession, settings.origin, origin);
      settings = { ...settings, origin };
      writeSettings(settingsFile, settings);
    } catch (error) {
      // The queries are still at the old address: the next start tries again.
      log(`could not bring the open queries along: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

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
    if (!window) {
      if (origin) void openWindow(origin);
      return;
    }
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => {
    if (staying) stayInMenuBar(staying);
    else if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', (event) => {
    if (leaving || !server?.owned) return;
    event.preventDefault();
    void quitOrStay();
  });
  // Told to stop from outside, not by the person in the app.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, quitCompletely);
  // Wait for the server to close its databases before the app goes.
  app.on('will-quit', (event) => {
    if (!server?.owned || quitting) return;
    event.preventDefault();
    quitting = true;
    void server.stop(impatient ? 1_000 : undefined).finally(() => app.quit());
  });
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      dialog.showErrorBox('Fox Schema could not start', error instanceof Error ? error.message : String(error));
      app.quit();
    });
}
