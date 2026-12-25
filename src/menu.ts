/**
 * The menu bar, and the right-click menu for text.
 *
 * Fox has its own shortcuts (⌘S save, ⇧⌘S safe mode, ⇧⌘F format, ⇧⌘C and ⌘K).
 * A menu item with the same keys would shadow them: see test/unit/menu.test.ts.
 */
import type { MenuItemConstructorOptions } from 'electron';

const REPO = 'https://github.com/tedious-code/foxSchema';

export interface MenuActions {
  newWindow: () => void;
  openLink: (url: string) => void;
  showLogs: () => void;
}

export function menuTemplate(actions: MenuActions, mac: boolean): MenuItemConstructorOptions[] {
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  const appMenu: MenuItemConstructorOptions = {
    role: 'appMenu',
    label: 'Fox Schema',
    submenu: [
      { role: 'about', label: 'About Fox Schema' },
      separator,
      { role: 'services' },
      separator,
      { role: 'hide', label: 'Hide Fox Schema' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      separator,
      { role: 'quit', label: 'Quit Fox Schema' },
    ],
  };
  return [
    ...(mac ? [appMenu] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: actions.newWindow },
        separator,
        { role: 'close' },
        ...(mac ? [] : [separator, { role: 'quit' } as const]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        separator,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        separator,
        { role: 'togglefullscreen' },
        separator,
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'User Guide', click: () => actions.openLink(`${REPO}/blob/main/docs/guides/user-guide.md`) },
        { label: 'Report a Problem', click: () => actions.openLink(`${REPO}/issues`) },
        separator,
        { label: 'Show Logs', click: actions.showLogs },
        ...(mac ? [] : [separator, { role: 'about' } as const]),
      ],
    },
  ];
}

export interface TextContext {
  isEditable: boolean;
  selectionText: string;
  linkURL: string;
}

/** Electron has no right-click menu of its own. Empty when there is nothing to offer. */
export function textMenu(context: TextContext, copyLink: (url: string) => void): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (/^https?:/.test(context.linkURL)) items.push({ label: 'Copy Link', click: () => copyLink(context.linkURL) });
  if (context.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
  else if (context.selectionText.trim()) items.push({ role: 'copy' });
  return items;
}
