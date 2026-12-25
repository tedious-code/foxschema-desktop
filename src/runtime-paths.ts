import { join } from 'node:path';

export interface RuntimePaths {
  node: string;
  foxEntry: string;
}

/** Layout written by scripts/prepare-runtime.mjs. */
export function runtimePaths(root: string, platform: NodeJS.Platform = process.platform): RuntimePaths {
  return {
    node: join(root, 'node', platform === 'win32' ? 'node.exe' : 'node'),
    foxEntry: join(root, 'fox', 'node_modules', 'foxschema', 'dist', 'index.js'),
  };
}
