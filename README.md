# Fox Schema desktop

[Fox Schema](https://foxschema.com) in its own window. This repo holds only the
window: it runs the published [`foxschema`](https://github.com/tedious-code/foxSchema)
package with its own copy of Node, so features and fixes come from there.

**Status: early.** It runs from source on macOS. There are no installers yet;
see [docs/PLAN.md](docs/PLAN.md). To use Fox today, install the `foxschema` package.

## Run it

You need Node 24 and a `foxschema` package that has the `serve` command and
`FOXSCHEMA_APP_SIGN_IN_KEY`. No published version has them yet, so build the package in the foxSchema repo:

```bash
npm run build
node apps/cli/scripts/prepare-publish.mjs
(cd apps/cli/npm-pack && npm pack)
```

Then, here:

```bash
npm ci
npx install-electron
npm run runtime -- ../path/to/foxschema-<version>.tgz
npm start
```

It uses the same saved connections and history as the `foxschema` command. If
Fox is already running, the window opens that one and leaves it running on quit.

**Workflows keep running after you quit.** If a workflow has a schedule or a
webhook that is on, or a run is under way, the windows close and Fox stays in the
menu bar (Windows and Linux: the notification area). Its menu opens Fox again or
quits completely. With nothing to run, or the workflow engine disabled, quitting
stops everything. Nothing runs while the computer is asleep or you are logged out.

## Test it

```bash
npm run typecheck
npm test            # rules and parsing, no window
npm run test:app    # the real app: compare, workflow, exports, windows, quit, crash
```

`test:app` opens windows, and uses a throwaway home folder and port. It skips
MongoDB, Redis and PostgreSQL unless given their ports on this machine. Run it
with all three before changing `prepare-runtime.mjs`:

```bash
docker run -d --rm --name fox-desktop-mongo -p 127.0.0.1:27117:27017 mongo:7
docker run -d --rm --name fox-desktop-redis -p 127.0.0.1:6479:6379 redis:7-alpine
docker run -d --rm --name fox-desktop-pg -p 127.0.0.1:5532:5432 -e POSTGRES_PASSWORD=desktop-test postgres:16-alpine
FOX_TEST_MONGO=27117 FOX_TEST_REDIS=6479 FOX_TEST_POSTGRES=5532 npm run test:app
```

## How it works

| File | Job |
|---|---|
| `src/main.ts` | The window, permissions, and starting and quitting |
| `src/fox-server.ts` | Runs `foxschema serve` and stops it with the app |
| `src/browser-sign-in.ts` | Google, Microsoft and GitHub sign-in through the person's browser |
| `src/background.ts` | What is left to run after quitting, and the menu bar icon's menu |
| `src/menu.ts` | The menu bar and right-click menu, clear of Fox's own shortcuts |
| `src/settings.ts` | The remembered window size and save folder |
| `src/navigation.ts` | What may open in the window; everything else goes to the browser |
| `scripts/prepare-runtime.mjs` | Fills `runtime/` with Node and Fox, and checks that every driver loads |

- **Real Node, not Electron's.** Fox runs workflows and code cells in separate
  `node --permission` processes.
- **The page is an ordinary web page.** It is sandboxed, has no access to Node,
  and there is no bridge from it to the app.
- **The server cannot outlive the app.** It stops when the app's end of its
  input closes, which also happens in a crash.

Apache-2.0. See [LICENSE](LICENSE).
