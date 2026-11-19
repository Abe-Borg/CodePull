# 1. Electron, TypeScript and the built-in SQLite

**Status:** accepted

## Context

The app must show a real code site in a real browser with the user's own session, run on Windows
first, keep everything local, and print PDFs that look the same on every machine.

## Decision

Electron with TypeScript in strict mode. React and Vite for the screens. Node's built-in `node:sqlite`
for the database.

## Why

- Electron ships Chromium. The page the user sees and the page the app reads are the same page, with
  the same session. Chromium's own print-to-PDF gives one renderer on every platform.
- The built-in SQLite needs no native module, so there is nothing to rebuild per Electron version and
  nothing extra to sign.
- One language across the main process, the screens and the code that runs inside the site page.

## Consequences

- The installer is large.
- `node:sqlite` is synchronous. Queries are small and local, and writes are grouped in transactions.
- The plan this app was built from named `better-sqlite3` and `pino`. The built-in SQLite and a small
  scrubbed logger that writes to the database replace them, with the same behaviour.
