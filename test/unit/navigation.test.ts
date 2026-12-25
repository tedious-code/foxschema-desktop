import assert from 'node:assert/strict';
import { test } from 'node:test';
import { destinationOf } from '../../src/navigation.ts';

const app = 'http://localhost:3210';

test('Fox pages stay in the app', () => {
  assert.equal(destinationOf(`${app}/#editor`, app), 'app');
  assert.equal(destinationOf(`${app}/api/files/1/download`, app), 'app');
});

test('other sites open in the browser, look-alikes included', () => {
  assert.equal(destinationOf('https://foxschema.com/docs', app), 'browser');
  assert.equal(destinationOf('http://localhost:3211/', app), 'browser');
  assert.equal(destinationOf('http://localhost.evil.example:3210/', app), 'browser');
  assert.equal(destinationOf('http://localhost:3210@evil.example/', app), 'browser');
});

test('files, scripts and other apps are refused', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'smb://host/share', 'http://localhost:3210.evil.example/', 'nonsense']) {
    assert.equal(destinationOf(url, app), 'refuse', url);
  }
});

test('provider sign-in is caught before it leaves the app', () => {
  assert.equal(destinationOf(`${app}/api/auth/sso/clerk/start`, app), 'browser-sign-in');
});
