# 9. Check for updates: on request, and the user installs

**Status:** accepted, 19 November 2026.

## Context

Releases are published on GitHub (`Abe-Borg/CodePull`, tags `vX.Y.Z`), each with the Windows installer
attached. Until 0.3.0 the app had no way to say that a newer one was out, and the README said it made
no update check, because a check contacts GitHub. The owner asked for a button that checks.

## Decision

- **Only when the user asks.** **Settings → About → Check for updates** is the one way a check
  starts. Nothing checks at start-up or on a timer, so the app still contacts nothing beyond UpCodes
  and Anthropic unless the user chooses the button.
- **One request, to a fixed address.** `GET https://api.github.com/repos/Abe-Borg/CodePull/releases/latest`
  with Electron's `net.fetch` (Chromium's network stack, so the system proxy and certificate store
  apply, as on an office network), no cookies, a 15-second limit, and a `CodePull/<version>`
  user agent. GitHub's `latest` excludes drafts and pre-releases. The answer is parsed with zod.
- **Compared by version number.** The tag is read as a semantic version; anything else is reported
  as unreadable rather than guessed at. The answer is one of available, current, ahead (a build from
  source) or failed with a plain sentence: no connection, timed out, no release, rate-limited (with
  the wait), an error status, or an unreadable answer. A check never throws to the screens.
- **The user downloads and installs.** **Open download page** opens the release page in the default
  browser. The panel names the installer to download and says to quit CodePull before running it.
- **Nothing from the network becomes an address.** The page opened is built from the parsed version
  number under this repository's releases page (`releasePage` in `src/main/updates.ts`). GitHub's own
  `html_url` and asset addresses are not used, and the screens cannot pass an address. This is the
  app's only `shell.openExternal`; `test/security.test.ts` allows exactly that call.
- **Release notes are shown as plain text.** Markdown marks, HTML tags and link addresses are removed
  in the main process, and the notes are cut at 4,000 characters.
- **In memory only.** The last answer is kept for the session (`State.update`) and logged without
  notes. Nothing is stored in the database.

## Why not download and install automatically

The installer is not code-signed. An updater that downloads and runs an unsigned installer by itself
would run whatever the release holds with no signature to check, and a self-updating app needs a
signing certificate on macOS anyway. Opening the release page keeps the person in the loop: they see
the version, the notes and the file before running it, and Windows SmartScreen still warns. If a
signing certificate is bought, an updater such as electron-updater can be reconsidered.

## Consequences

- A check reveals the app's version and the user's network address to GitHub, and only when asked.
  The README, the user guide and Settings → About say so.
- GitHub limits unauthenticated requests to 60 an hour per network address. A rate-limited check
  says how long to wait.
- The tests never reach GitHub: unit tests and the screens check answer with a recorded GitHub
  (`WorkspaceOptions.releases`), and the page that would open is recorded instead of opened.
- The release workflow must keep tagging releases `vX.Y.Z` and naming the Windows installer
  `CodePull-Setup-<version>-x64.exe` for the panel to name it. A release without that file is still
  offered, with "the file for your system".
