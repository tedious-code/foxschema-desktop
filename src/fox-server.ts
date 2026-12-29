/**
 * The Fox server: `foxschema serve`, run by the app's own copy of Node.
 *
 * Real Node, not Electron's: Fox starts its workflow engine and code cells as
 * `process.execPath --permission`, with a stripped environment.
 *
 * The server stops when its stdin closes, so it cannot outlive this app even
 * if the app crashes.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { type BackgroundWork, readWork } from './background.ts';
import type { RuntimePaths } from './runtime-paths.ts';

export interface FoxAddress {
  /** Carries a one-time sign-in link on a new install: never log it. */
  url: string;
  port: number;
  version: string | null;
}

export type ServerLine = { kind: 'ready' | 'running'; address: FoxAddress } | { kind: 'log'; text: string };

const START_LIMIT_MS = 60_000;
/** A little longer than `foxschema serve` gives its own shutdown. */
const STOP_LIMIT_MS = 10_000;
/** Long enough for an idle server; one busy with a query does not answer at all. */
const ANSWER_LIMIT_MS = 2_000;

/** Read one line of the server's output. */
export function parseServerLine(line: string): ServerLine {
  const match = /^foxschema-(ready|running) (.*)$/.exec(line);
  if (!match) return { kind: 'log', text: line };
  const kind = match[1] as 'ready' | 'running';
  try {
    const { url, port, version } = JSON.parse(match[2]!) as Record<string, unknown>;
    if (typeof url === 'string' && new URL(url).hostname === 'localhost' && typeof port === 'number') {
      return { kind, address: { url, port, version: typeof version === 'string' ? version : null } };
    }
  } catch {
    /* fall through */
  }
  // Not echoed: the line may hold a sign-in link.
  return { kind: 'log', text: `unreadable foxschema-${kind} line` };
}

/** What the server inherits: the person's environment, minus what would change how Node runs. */
export function serverEnv(parent: NodeJS.ProcessEnv, signInKey: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent };
  for (const key of Object.keys(env)) {
    if (/^(ELECTRON_|NODE_OPTIONS$|NODE_PATH$|NODE_ENV$)/i.test(key)) delete env[key];
  }
  // Fox would run `npm install -g`; this app updates as a whole.
  env.FOXSCHEMA_SELF_UPDATE = 'false';
  // The drivers are part of this app: Fox hides its install and remove buttons.
  env.FOXSCHEMA_MANAGED_DRIVERS = 'true';
  // Lets this app, and nothing else, collect a sign-in done in the browser.
  env.FOXSCHEMA_APP_SIGN_IN_KEY = signInKey;
  return env;
}

export class FoxServer {
  #child: ChildProcess;
  #exited: Promise<number | null>;
  #stopping = false;
  /** False when Fox was already running: it is not ours to stop. */
  readonly owned: boolean;
  readonly address: FoxAddress;
  /** See browser-sign-in.ts. A Fox that was already running does not know it. */
  readonly signInKey: string;

  private constructor(
    child: ChildProcess,
    exited: Promise<number | null>,
    owned: boolean,
    address: FoxAddress,
    signInKey: string
  ) {
    this.#child = child;
    this.#exited = exited;
    this.owned = owned;
    this.address = address;
    this.signInKey = signInKey;
  }

  static async start(paths: RuntimePaths, log: (text: string) => void, port?: number): Promise<FoxServer> {
    const args = [paths.foxEntry, 'serve', ...(port ? ['--port', String(port)] : [])];
    const signInKey = randomBytes(32).toString('hex');
    const child = spawn(paths.node, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: serverEnv(process.env, signInKey),
      windowsHide: true,
    });
    // Writing never happens, but a dead child must not raise EPIPE here.
    child.stdin.on('error', () => {});
    const exited = new Promise<number | null>((done) => {
      child.once('exit', (code) => done(code));
      child.once('error', (error) => {
        log(`could not start: ${error.message}`);
        done(null);
      });
    });

    const recent: string[] = [];
    const keep = (text: string) => {
      log(text);
      recent.push(text);
      if (recent.length > 20) recent.shift();
    };
    createInterface({ input: child.stderr }).on('line', keep);

    const started = new Promise<{ owned: boolean; address: FoxAddress }>((done) => {
      createInterface({ input: child.stdout }).on('line', (line) => {
        const read = parseServerLine(line);
        if (read.kind === 'log') keep(read.text);
        else done({ owned: read.kind === 'ready', address: read.address });
      });
    });

    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      started,
      // stdout can still hold the "already running" line when the exit arrives.
      exited.then((code) => new Promise<string>((done) => setTimeout(done, 500, `Fox stopped while starting (code ${code}).`))),
      new Promise<string>((done) => {
        timer = setTimeout(done, START_LIMIT_MS, 'Fox did not start within a minute.');
      }),
    ]);
    clearTimeout(timer);
    if (typeof outcome === 'string') {
      child.kill();
      throw new Error([outcome, ...recent.slice(-5)].join('\n'));
    }
    return new FoxServer(child, exited, outcome.owned, outcome.address, signInKey);
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  /** What workflows would still do with every window closed. */
  async backgroundWork(): Promise<BackgroundWork> {
    const res = await fetch(`http://localhost:${this.address.port}/api/workflow/background`, {
      headers: { 'x-fox-app-key': this.signInKey },
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    return readWork(res.ok ? await res.json() : null);
  }

  /** Called if our server ends without being asked to. */
  onCrash(report: (code: number | null) => void): void {
    if (!this.owned) return;
    void this.#exited.then((code) => {
      if (!this.#stopping) report(code);
    });
  }

  /**
   * Ask the server to finish, and end it if it does not. A database engine
   * inside the server (SQLite, DuckDB) can hold up everything else in it, the
   * request to stop too.
   */
  async stop(limitMs = STOP_LIMIT_MS): Promise<void> {
    if (!this.owned) return;
    this.#stopping = true;
    this.#child.stdin?.end();
    const timer = setTimeout(() => this.#child.kill('SIGKILL'), limitMs);
    await this.#exited;
    clearTimeout(timer);
  }
}
