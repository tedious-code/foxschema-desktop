/**
 * Starts the real app on the real runtime (`npm run runtime` first), with a
 * throwaway home folder, and never touches this machine's own Fox data.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';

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
    },
  });
  page = await app.firstWindow({ timeout: 60_000 });
  await page.waitForLoadState('load');
}

const answers = async () => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
};
async function goneWithin(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (!(await answers())) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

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

before(async () => {
  mkdirSync(join(home, 'electron'), { recursive: true });
  port = await freePort();
  await launch();
});
after(async () => {
  await app?.close().catch(() => {});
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
  const setup = await call('POST', '/api/auth/setup', {
    email: 'desktop-test@example.com',
    password: randomBytes(18).toString('base64url'),
  });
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
      option: { host: '', port: 0, user: '', database: file },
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

test('shows the workspace', async () => {
  await page.reload();
  await page.getByText('Skip — take me to the app').click({ timeout: 15_000 });
  await page.getByText('SQL Editor').first().waitFor({ timeout: 15_000 });
  if (process.env.SCREENSHOT) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: process.env.SCREENSHOT });
  }
});

test('quitting stops the server', async () => {
  assert.ok(await answers());
  await app.close();
  assert.ok(await goneWithin(1000), 'the server outlived the app');
});

test('a crash of the app stops the server too', async () => {
  await launch();
  assert.ok(await answers());
  app.process().kill('SIGKILL');
  assert.ok(await goneWithin(10_000), 'the server outlived the app');
});
