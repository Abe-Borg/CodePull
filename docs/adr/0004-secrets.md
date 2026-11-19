# 4. Secrets: one key, encrypted by the operating system; no site passwords

**Status:** accepted

## Decision

- The Anthropic API key is encrypted with Electron `safeStorage` (DPAPI on Windows, Keychain on macOS,
  the desktop keyring on Linux) and written to `anthropic-key.bin`. When no encryption is available the
  key is held in memory for the session and never written.
- The app does not store, type or autofill site passwords. The user signs in by hand in the account
  window. The session lives in that account's Chromium profile.
- The key never reaches the screens, the database, the logs or a request body other than the
  `x-api-key` header the SDK sends.

## Why

- A password manager is a product of its own. Signing in by hand, once, costs the user seconds and
  removes a whole class of risk.
- A per-account profile keeps sessions apart: two accounts never share cookies, and removing an
  account clears its profile.

## Enforcement

- Outbound requests to Claude are scanned for the key, for credential-shaped strings and for cookie
  headers. A hit refuses the request before it leaves.
- Every log line passes through a scrubber. Logs hold events, counts and timings. They hold no page
  text and no HTML.
- `test/agent-safety.test.ts`, `test/store.test.ts` and the workflow test assert these.

## Not built

Saved site passwords with autofill, described as optional in the plan.
