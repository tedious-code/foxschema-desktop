#!/usr/bin/env node
/**
 * Fill runtime/ with what the app runs: a copy of Node 24 and the foxschema
 * package with its database drivers.
 *
 *   npm run runtime -- 0.3.90                    a published version
 *   npm run runtime -- ../path/foxschema-*.tgz   a package built from source
 *
 * For now Node is the one running this script, so the result fits this
 * machine only. Stage 4 downloads the official build for each system.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const wanted = process.argv[2];
if (!wanted) {
  console.error('Usage: npm run runtime -- <foxschema version or .tgz>');
  process.exit(1);
}
if (!process.version.startsWith('v24.')) {
  console.error(`Run this with Node 24 (this is ${process.version}): the app ships the Node that runs it.`);
  process.exit(1);
}
const spec = wanted.endsWith('.tgz') ? `file:${resolve(wanted)}` : `foxschema@${wanted}`;
if (wanted.endsWith('.tgz') && !existsSync(wanted)) {
  console.error(`No such file: ${wanted}`);
  process.exit(1);
}

const runtime = join(dirname(fileURLToPath(import.meta.url)), '..', 'runtime');
rmSync(runtime, { recursive: true, force: true });
mkdirSync(join(runtime, 'node'), { recursive: true });
mkdirSync(join(runtime, 'fox'), { recursive: true });

const node = join(runtime, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
copyFileSync(process.execPath, node);
chmodSync(node, 0o755);

// The package is unpacked, not installed as a dependency: its workflow sandbox
// may read only the node_modules inside its own folder, so the drivers must be
// there and not beside it.
const fox = join(runtime, 'fox');
const windows = process.platform === 'win32';
const npm = (args, options = {}) =>
  execFileSync('npm', [...args, '--loglevel=error'], { cwd: fox, stdio: 'inherit', shell: windows, ...options });
const packed = npm(['pack', spec, '--silent', '--pack-destination', runtime], {
  cwd: runtime,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
})
  .trim()
  .split('\n')
  .pop();
execFileSync('tar', ['-xzf', packed, '-C', 'fox', '--strip-components=1'], { cwd: runtime });
rmSync(join(runtime, packed));

// No install scripts, except for the one driver that needs its own. MongoDB
// and Redis are not in the package; package.json here pins their versions.
const { foxDrivers } = JSON.parse(readFileSync(join(runtime, '..', 'package.json'), 'utf8'));
const extra = Object.entries(foxDrivers).map(([name, version]) => `${name}@${version}`);
npm(['install', ...extra, '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund']);
npm(['rebuild', 'better-sqlite3']);
// Db2 is left out: IBM's terms for shipping its client files are not checked
// yet. Not `--omit=optional`, which also drops other drivers' native files.
rmSync(join(fox, 'node_modules', 'ibm_db'), { recursive: true, force: true });

// A driver that is present but cannot load would only show when someone connects.
const drivers = ['pg', 'mysql2', 'mssql', 'oracledb', 'better-sqlite3', '@clickhouse/client', '@duckdb/node-api', '@napi-rs/keyring', ...Object.keys(foxDrivers)];
execFileSync(
  node,
  [
    '--input-type=module',
    '-e',
    `for (const name of ${JSON.stringify(drivers)}) await import(name);
     const { default: Database } = await import('better-sqlite3'); new Database(':memory:').close();
     const { DuckDBInstance } = await import('@duckdb/node-api'); await DuckDBInstance.create(':memory:');`,
  ],
  { cwd: fox, stdio: 'inherit' }
);
console.log(`drivers load: ${drivers.join(', ')}`);

const version = execFileSync(node, [join(fox, 'dist', 'index.js'), '--version'], {
  encoding: 'utf8',
}).trim();
console.log(`runtime/ ready: foxschema ${version} on Node ${process.version}`);
