import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorPage, providerOf, signInThroughBrowser, type SignInSteps } from '../../src/browser-sign-in.ts';

const ORIGIN = 'http://localhost:3210';
const START = `${ORIGIN}/api/auth/sso/github/start?app=one`;

/** Fox's answers in turn to `collect`; the last one repeats. */
function setUp(collect: Array<[number, unknown]>, choices: Array<'cancel' | 'open-again'> = [], asked: [number, unknown] = [200, { id: 'one', url: START }]) {
  const opened: string[] = [];
  const paths: string[] = [];
  let boxClosed = false;
  const steps: SignInSteps = {
    async fetch(url, init) {
      const path = url.replace(`${ORIGIN}/api/auth/sso/app`, '');
      paths.push(path);
      assert.equal((init.headers as Record<string, string>)['x-fox-app-key'], 'key');
      const [status, body] = path === '' ? asked : path === '/cancel' ? [200, {}] : collect.length > 1 ? collect.shift()! : collect[0]!;
      return new Response(JSON.stringify(body), { status });
    },
    openBrowser: async (url) => void opened.push(url),
    askToWait: (signal) =>
      choices.length
        ? Promise.resolve(choices.shift()!)
        : new Promise((done) => signal.addEventListener('abort', () => ((boxClosed = true), done('cancel')))),
  };
  return { steps, opened, paths, closed: () => boxClosed };
}
const run = (steps: SignInSteps) => signInThroughBrowser(ORIGIN, 'key', 'github', steps, 5);

test('waits for the browser, then goes where Fox says and closes the box', async () => {
  const t = setUp([[200, { done: false }], [200, { done: true, next: '/?sso_link=1' }]]);
  assert.equal(await run(t.steps), '/?sso_link=1');
  assert.deepEqual(t.opened, [START]);
  assert.ok(t.closed());
});

test('opens the browser again when asked, and stops when cancelled', async () => {
  const t = setUp([[200, { done: false }]], ['open-again', 'cancel']);
  assert.equal(await run(t.steps), errorPage('Sign-in was cancelled.'));
  assert.deepEqual(t.opened, [START, START]);
  assert.equal(t.paths.at(-1), '/cancel');
});

test("shows Fox's reason when the sign-in cannot start or has expired", async () => {
  const cannot = setUp([], [], [400, { error: 'Not at this address.' }]);
  assert.equal(await run(cannot.steps), errorPage('Not at this address.'));
  assert.deepEqual(cannot.opened, []);
  assert.equal(await run(setUp([[404, { error: 'Expired.' }]]).steps), errorPage('Expired.'));
});

test('never opens or shows another site', async () => {
  const elsewhere = setUp([], [], [200, { id: 'one', url: 'https://evil.example/' }]);
  await run(elsewhere.steps);
  assert.deepEqual(elsewhere.opened, []);
  for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example', 7]) {
    assert.equal(await run(setUp([[200, { done: true, next }]]).steps), '/');
  }
});

test('reads the provider from the button address', () => {
  assert.equal(providerOf(`${ORIGIN}/api/auth/sso/microsoft/start`), 'microsoft');
  assert.equal(providerOf(`${ORIGIN}/api/auth/sso/x%2Fy/start`), '');
});
