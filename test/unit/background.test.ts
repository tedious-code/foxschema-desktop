import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeWork, hasWork, readWork, trayMenu } from '../../src/background.ts';

test('stays only for workflows that have something to do', () => {
  assert.equal(hasWork(readWork({ automatic: 0, running: 0 })), false);
  assert.equal(hasWork(readWork({ automatic: 1, running: 0 })), true);
  assert.equal(hasWork(readWork({ automatic: 0, running: 1 })), true);
});

test('an answer from an older Fox means no work, not a stuck app', () => {
  for (const body of [null, undefined, 'x', {}, { error: 'Not found' }, { automatic: '3', running: -1 }, { automatic: NaN }]) {
    assert.equal(hasWork(readWork(body)), false);
  }
});

test('says what is left', () => {
  assert.equal(describeWork({ automatic: 1, running: 0 }), '1 workflow starts by itself');
  assert.equal(describeWork({ automatic: 2, running: 1 }), '2 workflows start by themselves, 1 run in progress');
});

test('the menu bar icon can always open and quit', () => {
  const done: string[] = [];
  const items = trayMenu({ automatic: 1, running: 0 }, () => void done.push('open'), () => void done.push('quit'));
  for (const item of items) (item.click as (() => void) | undefined)?.();
  assert.deepEqual(done, ['open', 'quit']);
});
