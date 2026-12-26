/** What the window remembers between starts. Nothing here is secret. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Settings {
  bounds?: Bounds;
  maximized?: boolean;
  /** Where the last file was saved. */
  saveFolder?: string;
  /** The person knows that workflows keep running after they quit. */
  knowsBackground?: boolean;
}

const isBounds = (value: unknown): value is Bounds =>
  typeof value === 'object' &&
  value !== null &&
  (['x', 'y', 'width', 'height'] as const).every((key) => Number.isFinite((value as Record<string, unknown>)[key]));

/** A missing or damaged file means defaults, never a failed start. */
export function readSettings(file: string): Settings {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return {
      ...(isBounds(raw.bounds) ? { bounds: raw.bounds } : {}),
      ...(raw.maximized === true ? { maximized: true } : {}),
      ...(typeof raw.saveFolder === 'string' ? { saveFolder: raw.saveFolder } : {}),
      ...(raw.knowsBackground === true ? { knowsBackground: true } : {}),
    };
  } catch {
    return {};
  }
}

export function writeSettings(file: string, settings: Settings): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.new`, JSON.stringify(settings, null, 2));
    renameSync(`${file}.new`, file);
  } catch {
    // Forgetting the window size is not worth an error message.
  }
}

/**
 * The remembered place, if its title bar can still be reached: the screen it
 * was on may have been unplugged since.
 */
export function reachableBounds(saved: Bounds | undefined, screens: Bounds[]): Bounds | undefined {
  if (!saved || saved.width < 400 || saved.height < 300) return undefined;
  const reachable = screens.some((screen) => {
    const across = Math.min(saved.x + saved.width, screen.x + screen.width) - Math.max(saved.x, screen.x);
    return across >= 100 && saved.y >= screen.y - 10 && saved.y <= screen.y + screen.height - 40;
  });
  return reachable ? saved : undefined;
}
