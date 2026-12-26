import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseServerLine, serverEnv } from '../../src/fox-server.ts';

test('reads the ready line', () => {
  const line = 'foxschema-ready {"url":"http://localhost:3210/#launch=abc","port":3210,"version":"0.3.84"}';
  assert.deepEqual(parseServerLine(line), {
    kind: 'ready',
    address: { url: 'http://localhost:3210/#launch=abc', port: 3210, version: '0.3.84' },
  });
});

test('refuses an address on another machine', () => {
  assert.equal(parseServerLine('foxschema-ready {"url":"http://evil.example/","port":80}').kind, 'log');
});

test('a broken ready line never puts its sign-in link in the log', () => {
  const read = parseServerLine('foxschema-ready {"url":"http://localhost:3210/#launch=secret"');
  assert.equal(read.kind, 'log');
  assert.ok(!JSON.stringify(read).includes('secret'));
});

test('the server does not inherit settings that change how Node runs', () => {
  const env = serverEnv({ PATH: '/bin', NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'test' }, 'key');
  assert.deepEqual(env, {
    PATH: '/bin',
    FOXSCHEMA_SELF_UPDATE: 'false',
    FOXSCHEMA_MANAGED_DRIVERS: 'true',
    FOXSCHEMA_APP_SIGN_IN_KEY: 'key',
  });
});
