/**
 * Keeping workflows running after the last window: the app leaves the Dock and
 * stays in the menu bar, so what still runs can be seen and stopped.
 */
import type { MenuItemConstructorOptions } from 'electron';

export interface BackgroundWork {
  /** Workflows that start by themselves: on a schedule or a webhook. */
  automatic: number;
  /** Runs under way. */
  running: number;
}

/** The server's answer, or no work when it is not one: an older Fox has no such address. */
export function readWork(body: unknown): BackgroundWork {
  const { automatic, running } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : 0);
  return { automatic: count(automatic), running: count(running) };
}

export const hasWork = (work: BackgroundWork): boolean => work.automatic + work.running > 0;

const some = (count: number, one: string, many: string) => (count === 1 ? `1 ${one}` : `${count} ${many}`);

/** What is left to do, in one line. */
export function describeWork({ automatic, running }: BackgroundWork): string {
  return [
    ...(automatic ? [some(automatic, 'workflow starts by itself', 'workflows start by themselves')] : []),
    ...(running ? [some(running, 'run in progress', 'runs in progress')] : []),
  ].join(', ');
}

export function trayMenu(work: BackgroundWork, open: () => void, quit: () => void): MenuItemConstructorOptions[] {
  return [
    { label: describeWork(work), enabled: false },
    { type: 'separator' },
    { label: 'Open Fox Schema', click: open },
    { label: 'Quit Completely', click: quit },
  ];
}
