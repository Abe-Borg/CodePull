# 4. Secrets: encrypted by the operating system, never shown, never sent to Claude

**Status:** accepted. Revised on 19 November 2026 to add saved site passwords.

## Decision

- The Anthropic API key is encrypted with Electron `safeStorage` (DPAPI on Windows, Keychain on macOS,
  the desktop keyring on Linux) and written to `anthropic-key.bin`. When no encryption is available the
  key is held in memory for the session and never written.
- **Site passwords are optional, one per account.** The user types it into a CodePull dialog once.
  It is encrypted with `safeStorage` and written to `site-passwords/<account id>.bin`. When no
  encryption is available it is not kept at all: there is no plaintext fallback and no session-only
  copy. The database records only `accounts.has_saved_password`.
- **It is used for one thing:** when the site signs the account out during a pull, the app signs in
  once on the site's own form (`signIn` in the site module), then lets the pull run again.
- Neither secret reaches the screens after entry, the database, the logs, or a request to Claude.

## How a saved password is typed

- The site module finds and focuses the form's fields and submits it. Its page programs take a field
  name, never a value (`src/sites/upcodes/sign-in.ts`).
- The main process types the value with `webContents.insertText`, as a keyboard would, after checking
  that the page is on the site's own host, is not loading, and that the focused element in the top
  document is the expected kind of field (`ElectronViewDriver.typeInto`). The value never enters a
  page program, so neither the page's scripts nor Claude are handed it.
- Sign-in may start only on the site's home page or its own sign-in page (`permittedSignIn`). Every
  load and submit is paced and stopped by a pause, like any other page load.
- It never answers a verification code, a human check or a third-party provider (Google, Microsoft,
  Apple). A refused password, any of those, or a second sign-out within half an hour of the app
  signing in stops the account as before; nothing is retried by itself.

## Why

- Unattended pulls are the product ([decision 6](0006-access-modes.md)). A session that expires
  overnight would otherwise stop a batch until the user returns.
- The operating system's own encryption ties the file to the user's account on that computer. A
  password manager is a product of its own; this keeps one password per account and nothing more.
- Typing as input events, after checks, keeps the value out of script source, logs and screenshots of
  app state. The site's own form receives it, as it would from the user.
- A per-account profile keeps sessions apart: two accounts never share cookies, and removing an
  account clears its profile and its saved password.

## Enforcement

- Outbound requests to Claude are scanned for the key, for every saved password and sign-in name, for
  credential-shaped strings and for cookie headers. A hit refuses the request before it leaves.
- Every log line passes through a scrubber. Logs hold events, counts and timings. They hold no page
  text, no HTML and no credential.
- `test/security.test.ts` checks statically that page programs take no credential, that typing checks
  the host and the focused field, and that the store never handles a password. The automation test
  signs in on the synthetic site's form, then searches every file the app and its browser wrote for
  the password in plain text, and finds it nowhere.
- Added 30 November 2026. What the user types is checked before it is stored, not only before it is
  sent. A request that holds a credential was refused but kept, in the database and on the home
  screen, with the credential in it. Now the request is recorded with `[redacted]` in its place and
  ends without a call; an answer that holds one is refused and nothing of it is kept; a plan whose
  title, facts or reasons hold one is not saved or approved (`holdsSecret`, `scrubDeep`). The
  screens check types a password into a request and finds it neither on the page nor in the
  database.
