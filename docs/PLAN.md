# Plan

1. **Prove it on one Mac.** Done: a compare, a workflow and a code cell run, and
   the server stops on quit and on a crash.
2. **A proper app.** Done on macOS: menus, a save window for exports, remembered
   window size and folder, a question before losing unsaved changes, restart
   after a server crash without losing the open page, MongoDB and Redis, and no
   driver install buttons (`FOXSCHEMA_MANAGED_DRIVERS` in foxSchema).
3. **Sign-in with Google, Microsoft and GitHub.** It must open in the person's
   browser and come back to the app, which needs a hand-over in foxSchema. Its
   built-in sign-in accepts only `http://localhost:3210` on a person's machine.
   Until then: email and password.
4. **Installers.** macOS, Windows and Linux, each with the official Node build
   for that system, and each tested on a clean machine.
5. **Signing, updates and releases.** Follows each `foxschema` release.

Decisions:

- **Electron, not Tauri:** one browser engine to test on every system, and no Rust.
- **Db2 comes later:** IBM's terms for shipping its client files are not checked yet.
- **Fox's own "Update now" is off here:** it would run `npm install -g`. The app
  updates as a whole.
