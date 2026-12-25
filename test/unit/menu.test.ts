import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MenuItemConstructorOptions } from 'electron';
import { menuTemplate, textMenu } from '../../src/menu.ts';

const actions = { newWindow() {}, openLink() {}, showLogs() {} };
const all = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
  items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? all(item.submenu) : [])]);

/** Shortcuts Fox's own pages use, and the menu roles that would take them. */
const FOX_KEYS = ['s', 'shift+s', 'shift+f', 'shift+c', 'k', 'enter'];
const CLASHING_ROLES = ['forceReload', 'pasteAndMatchStyle', 'toggleSpellChecker'];

for (const mac of [true, false]) {
  test(`no menu item takes one of Fox's shortcuts (${mac ? 'macOS' : 'Windows and Linux'})`, () => {
    for (const item of all(menuTemplate(actions, mac))) {
      const keys = String(item.accelerator ?? '').toLowerCase().replace('cmdorctrl+', '');
      assert.ok(!FOX_KEYS.includes(keys), `${item.label} uses ${keys}`);
      assert.ok(!CLASHING_ROLES.includes(item.role ?? ''), item.role);
    }
  });

  test(`can quit and copy from the menu (${mac ? 'macOS' : 'Windows and Linux'})`, () => {
    const roles = all(menuTemplate(actions, mac)).map((item) => item.role);
    for (const role of ['quit', 'copy', 'paste', 'close', 'about'] as const) assert.ok(roles.includes(role), role);
  });
}

test('right-click offers only what applies', () => {
  const roles = (context: Parameters<typeof textMenu>[0]) => textMenu(context, () => {}).map((i) => i.role ?? i.label);
  assert.deepEqual(roles({ isEditable: false, selectionText: '', linkURL: '' }), []);
  assert.deepEqual(roles({ isEditable: false, selectionText: 'abc', linkURL: '' }), ['copy']);
  assert.deepEqual(roles({ isEditable: true, selectionText: '', linkURL: '' }), ['cut', 'copy', 'paste', 'selectAll']);
  assert.deepEqual(roles({ isEditable: false, selectionText: '', linkURL: 'https://foxschema.com' }), ['Copy Link']);
});
