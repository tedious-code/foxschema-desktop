/**
 * Starts the real app on the real runtime (`npm run runtime` first), with a
 * throwaway home folder, and never touches this machine's own Fox data.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { type FakeGitHub, startFakeGitHub } from './fake-github.ts';

const root = join(import.meta.dirname, '..', '..');
const home = mkdtempSync(join(tmpdir(), 'fox-desktop-'));
const electronPath = createRequire(import.meta.url)('electron') as string;

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createServer().on('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

let port = 0;
const owner = { email: 'desktop-test@example.com', password: randomBytes(18).toString('base64url') };
let github: FakeGitHub;
let app: ElectronApplication;
let page: Page;

async function launch(): Promise<void> {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [root, `--user-data-dir=${join(home, 'electron')}`],
    env: {
      PATH: process.env.PATH!,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'appdata'),
      LOCALAPPDATA: join(home, 'localappdata'),
      ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
      FOXSCHEMA_PORT: String(port),
      // Its own key, so the test never asks this machine's keychain.
      FOXSCHEMA_KEY: 'ab'.repeat(32),
      SIGNUP_WEBHOOK_URL: 'off',
      UPDATE_FEED_URL: 'off',
      FOX_VERIFY_MAIL_URL: 'off',
      FOX_ACCOUNT_MAIL_URL: 'off',
      ...github.env,
    },
  });
  page = await firstRealWindow();
  await page.waitForLoadState('load');
}

/** Not firstWindow(): after a port change that is the page without a window that brings the queries along. */
async function firstRealWindow(): Promise<Page> {
  for (const end = Date.now() + 60_000; Date.now() < end; ) {
    for (const candidate of app.windows()) {
      try {
        if (await (await app.browserWindow(candidate)).evaluate((window) => Boolean(window))) return candidate;
      } catch {
        // It closed while we looked.
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('no window opened');
}

const answers = async () => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
};
async function answersWithin(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await answers()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}
async function goneWithin(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (!(await answers())) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/** Answer the app's own message boxes with this button, and keep what they said. */
const answerDialogs = (button: number) =>
  app.evaluate(({ dialog }, response) => {
    const said: string[] = [];
    (globalThis as { said?: string[] }).said = said;
    const note = (args: unknown[]) => void said.push((args.at(-1) as { message: string }).message);
    dialog.showMessageBox = (async (...args: unknown[]) => (note(args), { response, checkboxChecked: false })) as never;
    dialog.showMessageBoxSync = ((...args: unknown[]) => (note(args), response)) as never;
  }, button);
const dialogsSaid = () => app.evaluate(() => (globalThis as { said?: string[] }).said ?? []);

/** A request made by the page itself, with the window's own session. */
const call = (method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(p as string, {
        method: m as string,
        headers: b === undefined ? {} : { 'content-type': 'application/json' },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    [method, path, body] as const
  );

/** Type into the SQL editor of this window, as a person does. */
async function typeQuery(window: Page, sql: string): Promise<void> {
  await window.getByTestId('view-sql-editor-btn').click();
  await window.locator('.view-lines').first().click();
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
  await window.keyboard.type(sql);
}
/** Everything the editor has saved in this app, from every window. */
const savedQueries = (window: Page) =>
  window.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('foxschema-sql-editor'))
      .flatMap((key) => (JSON.parse(localStorage.getItem(key)!).state?.tabs ?? []) as Array<{ sql: string }>)
      .map((tab) => tab.sql)
      .join('\n')
  );

before(async () => {
  mkdirSync(join(home, 'electron'), { recursive: true });
  port = await freePort();
  github = await startFakeGitHub(home, owner.email);
  await launch();
});
after(async () => {
  // Not close(): after a failed test the app may rightly refuse to quit.
  try {
    app?.process().kill('SIGKILL');
  } catch {
    // Already gone.
  }
  github?.close();
  rmSync(home, { recursive: true, force: true });
});

test('opens Fox, signed in as the owner of a new install', async () => {
  assert.equal(new URL(page.url()).origin, `http://localhost:${port}`);
  await page.waitForFunction(() => !location.hash.includes('launch='));
  const logs = await app.evaluate(({ app: electron }) => electron.getPath('logs'));
  assert.doesNotMatch(readFileSync(join(logs, 'fox-server.log'), 'utf8'), /launch=/, 'the sign-in link was logged');
  const me = await call('GET', '/api/auth/me');
  assert.equal(me.status, 200, JSON.stringify(me.body));
});

test('the page has no access to Node', async () => {
  assert.deepEqual(
    await page.evaluate(() => [typeof (globalThis as { process?: unknown }).process, typeof (globalThis as { require?: unknown }).require]),
    ['undefined', 'undefined']
  );
});

test('other sites go to the browser, not a new window', async () => {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  await page.evaluate(() => void window.open('https://foxschema.com/docs'));
  await page.waitForTimeout(300);
  assert.deepEqual(await app.evaluate(() => (globalThis as { opened?: string[] }).opened), ['https://foxschema.com/docs']);
  assert.equal(app.windows().length, 1);
});

test('compares two databases', async () => {
  const setup = await call('POST', '/api/auth/setup', owner);
  assert.equal(setup.status, 200, JSON.stringify(setup.body));
  const make = async (name: string, sql: string) => {
    const file = join(home, name);
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
    const saved = await call('POST', '/api/connections', {
      name,
      dialect: 'sqlite',
      schema: 'main',
      option: { host: '', port: 0, username: '', database: file },
    });
    const id = saved.body?.id ?? saved.body?.connection?.id;
    assert.ok(id, JSON.stringify(saved.body));
    return { connectionId: id as string };
  };
  const compared = await call('POST', '/api/compare', {
    source: await make('a.db', 'CREATE TABLE customer (id INTEGER PRIMARY KEY, email TEXT)'),
    target: await make('b.db', 'CREATE TABLE customer (id INTEGER PRIMARY KEY)'),
  });
  assert.equal(compared.status, 200, JSON.stringify(compared.body).slice(0, 400));
  assert.match(JSON.stringify(compared.body), /email/i);
});

test('runs a code cell in its sandbox', async () => {
  const cell = await call('POST', '/api/sql/code-cell', { kind: 'js', body: 'return [{ answer: 6 * 7 }];' });
  assert.equal(cell.status, 200, JSON.stringify(cell.body));
  assert.match(JSON.stringify(cell.body), /42/);
});

test('has MongoDB and Redis, and offers no driver installs', async () => {
  const { body } = await call('GET', '/api/system/drivers?latest=1');
  assert.equal(body.managed, true);
  const installed = Object.fromEntries(
    (body.drivers as Array<{ packageName: string; installed: boolean }>).map((d) => [d.packageName, d.installed])
  );
  assert.equal(installed.mongodb, true);
  assert.equal(installed.redis, true);
  assert.equal(installed.ibm_db, false);
  assert.equal((await call('POST', '/api/system/drivers/install', { packageName: 'ibm_db' })).status, 403);
});

/** Live databases, when given as ports on this machine: see README.md, "Test it". */
for (const [dialect, port] of [
  ['mongodb', process.env.FOX_TEST_MONGO],
  ['redis', process.env.FOX_TEST_REDIS],
] as const) {
  test(`writes to and reads from ${dialect}`, { skip: !port }, async () => {
    const statements =
      dialect === 'redis'
        ? ["INSERT INTO desktop (id, v) VALUES ('1', 'works')", "SELECT id, v FROM desktop WHERE id = '1'"]
        : ["INSERT INTO desktop (id, v) VALUES (1, 'works')", 'SELECT v FROM desktop WHERE id = 1'];
    const answer = await call('POST', '/api/sql/execute', {
      dialect,
      option: { host: '127.0.0.1', port: Number(port), username: '', password: '', database: dialect === 'redis' ? '0' : 'test' },
      statements,
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.match(JSON.stringify(answer.body.results?.at(-1)), /works/, JSON.stringify(answer.body).slice(0, 600));
  });
}

test('runs a workflow in its sandbox', async () => {
  const services = await call('GET', '/api/system/services');
  assert.equal(services.body.engine?.state, 'running', JSON.stringify(services.body.engine));
  await call('PUT', '/api/workflow/settings', { state: 'enabled' });
  const saved = await call('PUT', '/api/workflow/engine/workflows/desktop', {
    id: 'desktop',
    name: 'Desktop',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true, inputData: [{ id: 1, email: 'ada@example.com' }] }],
    pipelines: [
      {
        id: 'main',
        name: 'Main',
        pipes: [
          { id: 'start', role: 'source', type: 'source.trigger.manual', config: { triggerId: 'manual' } },
          { id: 'greet', role: 'transform', type: 'transform.map', config: { mappings: { greeting: 'email' }, includeOriginal: true } },
        ],
        edges: [{ from: 'start', to: 'greet', fromPort: 'out' }],
      },
    ],
  });
  assert.ok(saved.status < 300, JSON.stringify(saved.body));
  const run = await call('POST', '/api/workflow/engine/workflows/desktop/run');
  const id = run.body.runId ?? run.body.id;
  let status = 'queued';
  for (let i = 0; i < 60 && !['succeeded', 'failed', 'cancelled'].includes(status); i++) {
    await new Promise((r) => setTimeout(r, 500));
    status = (await call('GET', `/api/workflow/engine/runs/${id}`)).body?.status ?? status;
  }
  assert.equal(status, 'succeeded');
});

/**
 * PostgreSQL, because its driver is a package: the sandbox may read only the
 * node_modules inside Fox's own folder. SQLite passes wherever the drivers are.
 */
const postgres = process.env.FOX_TEST_POSTGRES;
test('a workflow can load a database driver inside the sandbox', { skip: !postgres }, async () => {
  const saved = await call('POST', '/api/connections', {
    name: 'workflow-postgres',
    dialect: 'postgres',
    schema: 'public',
    savePassword: true,
    option: { host: '127.0.0.1', port: Number(postgres), username: 'postgres', password: 'desktop-test', database: 'postgres' },
  });
  const id = saved.body?.connection?.id;
  assert.ok(id, JSON.stringify(saved.body));
  // What "Allow in workflows" does on the screen.
  const grant = await call('PUT', `/api/workflow/connections/${id}/grant`);
  assert.equal(grant.status, 200, JSON.stringify(grant.body));
  const put = await call('PUT', '/api/workflow/engine/workflows/desktop-db', {
    id: 'desktop-db',
    name: 'Desktop database',
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: [
      {
        id: 'main',
        name: 'Main',
        pipes: [
          { id: 'read', role: 'source', type: 'source.db.sql', credentialId: grant.body.credentialId, config: { sql: 'SELECT 42 AS answer' } },
        ],
        edges: [],
      },
    ],
  });
  assert.ok(put.status < 300, JSON.stringify(put.body));
  const run = await call('POST', '/api/workflow/engine/workflows/desktop-db/run');
  const runId = run.body.runId ?? run.body.id;
  let last: { status?: string } = {};
  for (let i = 0; i < 40 && !['succeeded', 'failed', 'cancelled'].includes(last.status ?? ''); i++) {
    await new Promise((r) => setTimeout(r, 500));
    last = (await call('GET', `/api/workflow/engine/runs/${runId}`)).body ?? {};
  }
  assert.equal(last.status, 'succeeded', JSON.stringify(last).slice(0, 800));
});

test('shows the workspace', async () => {
  await page.reload();
  await page.getByText('Skip — take me to the app').click({ timeout: 15_000 });
  await page.getByText('SQL Editor').first().waitFor({ timeout: 15_000 });
  if (process.env.SCREENSHOT) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: process.env.SCREENSHOT });
  }
});

test('the drivers list has no install, remove or update buttons', async () => {
  const card = page.getByTestId('home-drivers');
  if (!(await card.isVisible())) await page.getByText('System status & database drivers').click();
  await card.getByText('MongoDB', { exact: true }).waitFor({ timeout: 10_000 });
  assert.equal(await card.getByRole('button').count(), 0);
});

test('saves an export where asked, and remembers the folder', async () => {
  const folder = join(home, 'exports');
  mkdirSync(folder);
  // The system's save window cannot be driven from here, so choose for it.
  await app.evaluate(({ session }, to) => {
    session.defaultSession.once('will-download', (_event, item) => {
      (globalThis as { offered?: string }).offered = item.getSaveDialogOptions().defaultPath;
      item.setSavePath(`${to}/${item.getFilename()}`);
    });
  }, folder);
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['a,b\n1,2\n'], { type: 'text/csv' }));
    link.download = 'rows.csv';
    link.click();
  });
  const file = join(folder, 'rows.csv');
  for (let i = 0; i < 50; i++) {
    try {
      if (readFileSync(join(home, 'electron', 'window.json'), 'utf8').includes('exports')) break;
    } catch {
      /* not written yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(readFileSync(file, 'utf8'), 'a,b\n1,2\n');
  assert.match(await app.evaluate(() => (globalThis as { offered?: string }).offered ?? ''), /rows\.csv$/);
  assert.equal(JSON.parse(readFileSync(join(home, 'electron', 'window.json'), 'utf8')).saveFolder, folder);
});

test('opens a second window from the menu, still signed in', async () => {
  const opening = app.waitForEvent('window');
  await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()!.items.find((item) => item.label === 'File')!;
    file.submenu!.items.find((item) => item.label === 'New Window')!.click();
  });
  const second = await opening;
  await second.waitForLoadState('load');
  assert.equal(await second.evaluate(async () => (await fetch('/api/auth/me')).status), 200);
  await second.close();
});

test('a new window does not cover the first, and each keeps its own queries', async () => {
  const opening = app.waitForEvent('window');
  await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()!.items.find((item) => item.label === 'File')!;
    file.submenu!.items.find((item) => item.label === 'New Window')!.click();
  });
  const second = await opening;
  await second.waitForLoadState('load');
  const places = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.getBounds()));
  assert.notDeepEqual([places[0]!.x, places[0]!.y], [places[1]!.x, places[1]!.y]);

  await typeQuery(page, "SELECT 'first window'");
  await typeQuery(second, "SELECT 'second window'");
  await typeQuery(page, ' -- typed last');
  // Two windows saving at the same moment settle within a second or so.
  await until('both queries are saved', async () => {
    const saved = await savedQueries(page);
    return /first window' -- typed last/.test(saved) && /second window/.test(saved);
  });
  await second.close();
  await page.reload();
  await page.getByTestId('view-sql-editor-btn').click();
  await page.locator('.view-lines').first().waitFor();
  // The closed window's query is now a tab here.
  assert.match(await savedQueries(page), /second window/);
  await page.getByTestId('home-open-btn').click();
});

test('asks before closing a window with unsaved changes', async () => {
  await page.evaluate(() => {
    const keep = (event: Event) => event.preventDefault();
    (globalThis as { keep?: unknown }).keep = keep;
    addEventListener('beforeunload', keep);
  });
  await page.mouse.click(700, 20);
  await answerDialogs(0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(await dialogsSaid(), ['Leave without saving?']);
  assert.equal(app.windows().length, 1, 'the window closed although the answer was Stay');
  await page.evaluate(() => removeEventListener('beforeunload', (globalThis as { keep?: () => void }).keep!));
});

/** Stands in for the browser and its waiting box: keeps the address, and the box open. */
const catchBrowser = () =>
  app.evaluate(({ shell, dialog }) => {
    const kept = { opened: [] as string[], boxes: [] as string[], closed: 0, press: (_button: number) => {} };
    (globalThis as { kept?: typeof kept }).kept = kept;
    shell.openExternal = async (url) => void kept.opened.push(url);
    dialog.showMessageBox = ((_window: unknown, box: { message: string; signal: AbortSignal }) => {
      kept.boxes.push(box.message);
      return new Promise((done) => {
        kept.press = (response) => done({ response, checkboxChecked: false });
        box.signal.addEventListener('abort', () => (kept.closed++, done({ response: 0, checkboxChecked: false })));
      });
    }) as never;
  });
type Kept = { opened: string[]; boxes: string[]; closed: number; press: (button: number) => void };
const kept = () =>
  app.evaluate(() => {
    const { opened, boxes, closed } = (globalThis as unknown as { kept: Kept }).kept;
    return { opened, boxes, closed };
  });

/** Sign out, press Fox's own GitHub button, and get the address the browser was sent to. */
async function pressGitHub(): Promise<string> {
  await call('POST', '/api/auth/logout', {});
  await page.goto(`http://localhost:${port}/`);
  await catchBrowser();
  // Not click(): it waits for the page the app keeps the window from opening.
  await page.getByTestId('auth-sso-buttons-continue-github').evaluate((button: HTMLElement) => button.click());
  for (let i = 0; i < 50 && (await kept()).opened.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
  return (await kept()).opened[0]!;
}

/** What the browser does: Fox, GitHub, and back to Fox. Returns the last page. */
async function signInInBrowser(address: string): Promise<{ text: string; cookies: string[] }> {
  const start = await fetch(address, { redirect: 'manual' });
  const authorize = new URL(start.headers.get('location')!);
  assert.equal(authorize.hostname, 'github.com');
  assert.equal(authorize.searchParams.get('redirect_uri'), `http://localhost:${port}/api/auth/sso/github/callback`);
  const back = await fetch(
    `${authorize.searchParams.get('redirect_uri')}?code=ok&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`,
    { redirect: 'manual', headers: { cookie: start.headers.getSetCookie()[0]!.split(';')[0]! } }
  );
  return { text: await back.text(), cookies: back.headers.getSetCookie() };
}

test('signs in with GitHub through the browser', async () => {
  // The first time, Fox asks for the password of the account with that email.
  const linking = page.waitForURL(/sso_link=1/, { timeout: 15_000 });
  await Promise.all([linking, pressGitHub().then(signInInBrowser)]);
  assert.equal((await call('POST', '/api/auth/sso/link', { password: owner.password })).status, 200);

  const address = await pressGitHub();
  const before = await page.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user ?? null);
  assert.equal(before, null, 'still signed in');
  const last = await signInInBrowser(address);
  assert.match(last.text, /You are signed in/);
  assert.ok(!last.cookies.some((cookie) => /^sid=[^;]/.test(cookie)), 'the browser got the session too');
  await page.getByTestId('home-drivers').or(page.getByText('Welcome to FoxSchema')).first().waitFor({ timeout: 15_000 });
  assert.equal((await call('GET', '/api/auth/me')).body.user.email, owner.email);
  const { boxes, closed } = await kept();
  assert.deepEqual(boxes, ['Finish signing in in your browser']);
  assert.equal(closed, 1, 'the waiting box stayed open');
});

test('a sign-in can be cancelled, and then signs nobody in', async () => {
  const address = await pressGitHub();
  const cancelled = page.waitForURL(/sso_error=/, { timeout: 15_000 }).catch(() => {});
  await app.evaluate(() => (globalThis as unknown as { kept: Kept }).kept.press(0));
  await cancelled;
  await page.getByText('Sign-in was cancelled').waitFor({ timeout: 10_000 });
  assert.match(await (await fetch(address)).text(), /Sign-in did not finish/);
  assert.equal((await call('POST', '/api/auth/login', owner)).status, 200);
  await page.goto(`http://localhost:${port}/`);
});

test('the page itself cannot ask for a sign-in', async () => {
  assert.equal((await call('POST', '/api/auth/sso/app', { provider: 'github' })).status, 403);
});

test('restarts a crashed server under the open page', { skip: process.platform === 'win32' }, async () => {
  await page.evaluate(() => void ((globalThis as { mark?: string }).mark = 'unsaved work'));
  await answerDialogs(0);
  const pid = Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim());
  process.kill(pid, 'SIGKILL');
  assert.ok(await goneWithin(3000));
  let back = false;
  for (let i = 0; i < 60 && !back; i++) {
    await new Promise((r) => setTimeout(r, 250));
    back = await answers();
  }
  assert.ok(back, 'the server did not come back');
  assert.deepEqual(await dialogsSaid(), ['Fox Schema stopped working']);
  assert.equal(await page.evaluate(() => (globalThis as { mark?: string }).mark), 'unsaved work');
  assert.equal((await call('GET', '/api/auth/me')).status, 200, 'signed out by the restart');
});

test('quitting stops the server', async () => {
  assert.ok(await answers());
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setBounds({ x: 60, y: 80, width: 1100, height: 700 });
  });
  await app.close();
  assert.ok(await goneWithin(1000), 'the server outlived the app');
});

test('opens where it was, and a crash of the app stops the server too', async () => {
  await launch();
  const { width, height } = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
  assert.deepEqual({ width, height }, { width: 1100, height: 700 });
  assert.ok(await answersWithin(10_000));
  app.process().kill('SIGKILL');
  assert.ok(await goneWithin(10_000), 'the server outlived the app');
});

test('open queries come along when Fox starts on another port, and go back', async () => {
  const usual = port;
  const start = async (at: number) => {
    port = at;
    await launch();
    await page.getByTestId('view-sql-editor-btn').click();
    await page.locator('.view-lines').first().waitFor();
    assert.equal(new URL(page.url()).port, String(at));
  };
  await start(await freePort());
  assert.match(await savedQueries(page), /typed last/);
  await typeQuery(page, "SELECT 'on another port'");
  await until('the query is saved', async () => /on another port/.test(await savedQueries(page)));
  await app.close();
  await start(usual);
  assert.match(await savedQueries(page), /on another port/);
  await app.close();
});

test('a query that keeps the server busy: asks, then quits at once', async () => {
  await launch();
  const saved = await call('POST', '/api/connections', {
    name: 'busy.db', dialect: 'sqlite', schema: 'main', option: { host: '', port: 0, username: '', database: join(home, 'a.db') },
  });
  const connectionId = saved.body?.id ?? saved.body?.connection?.id;
  assert.ok(connectionId, JSON.stringify(saved.body));
  await page.evaluate((id) => {
    const endless = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 900000000) SELECT count(*) FROM n';
    void fetch('/api/sql/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ connectionId: id, statements: [endless] }),
    }).catch(() => {});
  }, connectionId);
  await until('the server is busy', async () => !(await answers()));

  await answerDialogs(0);
  await quit();
  await until('the question', async () => (await dialogsSaid()).length > 0);
  assert.deepEqual(await dialogsSaid(), ['Fox Schema is still working']);
  assert.equal(await windowCount(), 1, 'closed although the answer was Keep Open');

  await answerDialogs(1);
  const gone = app.waitForEvent('close');
  const from = Date.now();
  await quit();
  await gone;
  assert.ok(Date.now() - from < 6_000, `took ${Date.now() - from} ms`);
  assert.ok(await goneWithin(1000), 'the server outlived the app');
});

/** Quit as a person does, from the menu or with the keys. */
const quit = () => app.evaluate(({ app: electron }) => void setTimeout(() => electron.quit(), 0));
const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
async function until(what: string, done: () => Promise<boolean>, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`never happened: ${what}`);
}

test('with a scheduled workflow, quitting closes the windows and keeps it running', async () => {
  await launch();
  const scheduled = (enabled: boolean) =>
    call('PUT', '/api/workflow/engine/workflows/every-minute', {
      id: 'every-minute',
      name: 'Every minute',
      triggers: [{ id: 'cron', kind: 'cron', enabled, cron: '* * * * *' }],
      pipelines: [
        { id: 'main', name: 'Main', pipes: [{ id: 'start', role: 'source', type: 'source.trigger.cron', config: { triggerId: 'cron' } }], edges: [] },
      ],
    });
  const saved = await scheduled(true);
  assert.ok(saved.status < 300, JSON.stringify(saved.body));

  // Cancel changes nothing.
  await answerDialogs(2);
  await quit();
  await until('the question', async () => (await dialogsSaid()).length > 0);
  assert.deepEqual(await dialogsSaid(), ['Keep your workflows running?']);
  assert.equal(await windowCount(), 1);

  await answerDialogs(0);
  await quit();
  await until('no window left', async () => (await windowCount()) === 0);
  assert.ok(await answers(), 'the server stopped');
  if (process.platform === 'darwin') {
    await until('left the Dock', () => app.evaluate(({ app: electron }) => !electron.dock!.isVisible()));
  }

  // It starts by itself with no window open. A new schedule is picked up
  // within 30 seconds, and then starts on the next full minute.
  const data = readdirSync(home, { recursive: true, encoding: 'utf8' }).find((name) => name.endsWith('workflow-engine.sqlite'))!;
  const workflows = new DatabaseSync(join(home, data), { readOnly: true });
  const runs = workflows.prepare("SELECT count(*) AS n FROM workflow_runs WHERE workflow_id = 'every-minute'");
  await until('a scheduled run', async () => (runs.get() as { n: number }).n > 0, 95_000);
  workflows.close();
  assert.equal(await windowCount(), 0);

  const opening = app.waitForEvent('window');
  await app.evaluate(({ app: electron }) => void electron.emit('second-instance'));
  page = await opening;
  await page.waitForLoadState('load');

  // Asked once only. And with nothing left to run, quitting is quitting.
  await answerDialogs(2);
  await quit();
  await until('no window left', async () => (await windowCount()) === 0);
  assert.deepEqual(await dialogsSaid(), []);
  const again = app.waitForEvent('window');
  await app.evaluate(({ app: electron }) => void electron.emit('second-instance'));
  page = await again;
  await page.waitForLoadState('load');
  const off = await scheduled(false);
  assert.ok(off.status < 300, JSON.stringify(off.body));
  const gone = app.waitForEvent('close');
  await quit();
  await gone;
  assert.ok(await goneWithin(1000), 'the server outlived the app');
});

test('beside a Fox it did not start, says why browser sign-in is not possible', async () => {
  const other = spawn(join(root, 'runtime', 'node', process.platform === 'win32' ? 'node.exe' : 'node'), [
    join(root, 'runtime', 'fox', 'dist', 'index.js'), 'serve', '--port', String(port),
  ], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, FOXSCHEMA_KEY: 'ab'.repeat(32), SIGNUP_WEBHOOK_URL: 'off', UPDATE_FEED_URL: 'off', ...github.env },
  });
  try {
    assert.ok(await answersWithin(30_000));
    await launch();
    await call('POST', '/api/auth/logout', {});
    await page.goto(`http://localhost:${port}/`);
    await answerDialogs(0);
    await page.getByTestId('auth-sso-buttons-continue-github').evaluate((button: HTMLElement) => button.click());
    for (let i = 0; i < 50 && (await dialogsSaid()).length === 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(await dialogsSaid(), ['Fox Schema is also running outside this app']);
    await app.close();
    assert.ok(await answers(), 'the app stopped a server it did not start');
  } finally {
    other.stdin.end();
  }
  assert.ok(await goneWithin(10_000));
});
