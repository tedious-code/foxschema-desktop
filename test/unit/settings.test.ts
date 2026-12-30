import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { besideBounds, reachableBounds, readSettings, writeSettings } from '../../src/settings.ts';

const folder = mkdtempSync(join(tmpdir(), 'fox-settings-'));
after(() => rmSync(folder, { recursive: true, force: true }));

const laptop = { x: 0, y: 0, width: 1440, height: 900 };
const right = { x: 1440, y: 0, width: 1920, height: 1080 };
const place = { x: 1600, y: 100, width: 1200, height: 800 };

test('keeps a place on a second screen, and drops it once that screen is gone', () => {
  assert.deepEqual(reachableBounds(place, [laptop, right]), place);
  assert.equal(reachableBounds(place, [laptop]), undefined);
});

test('drops a window that is too small, or whose title bar is off the screen', () => {
  assert.equal(reachableBounds({ ...laptop, width: 50 }, [laptop]), undefined);
  assert.equal(reachableBounds({ x: 0, y: -400, width: 900, height: 700 }, [laptop]), undefined);
});

test('writes and reads back; a damaged file means defaults', () => {
  const file = join(folder, 'nested', 'window.json');
  writeSettings(file, { bounds: place, saveFolder: '/tmp' });
  assert.deepEqual(readSettings(file), { bounds: place, saveFolder: '/tmp' });
  writeFileSync(file, '{ broken');
  assert.deepEqual(readSettings(file), {});
  writeFileSync(file, '{"bounds":{"x":"left"},"saveFolder":7}');
  assert.deepEqual(readSettings(file), {});
});

test('puts a new window beside the one in front, on the screen', () => {
  const front = { x: 100, y: 100, width: 1000, height: 700 };
  assert.deepEqual(besideBounds(front, laptop), { x: 128, y: 128, width: 1000, height: 700 });
  // No room to the right: from the left edge again.
  assert.equal(besideBounds({ ...front, x: 430 }, laptop).x, 0);
  // As large as the screen: smaller, so the one behind still shows.
  const over = besideBounds(laptop, laptop);
  assert.ok(over.x > 0 && over.y > 0 && over.x + over.width <= laptop.width && over.y + over.height <= laptop.height);
});

test('remembers where the pages were served', () => {
  const file = join(folder, 'origin.json');
  writeSettings(file, { origin: 'http://localhost:3211' });
  assert.deepEqual(readSettings(file), { origin: 'http://localhost:3211' });
});
