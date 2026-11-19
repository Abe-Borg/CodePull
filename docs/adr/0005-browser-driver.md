# 5. Drive Electron's own browser views; do not add a second automation stack

**Status:** accepted

## Decision

Each account has one `WebContentsView` in its own persistent profile, hosted in a small window with a
toolbar. The same view serves sign-in by hand, assisted capture and automated pulls. App code reaches
the page only by running app-owned functions in an isolated world.

## Why

- One browser, one session, one set of navigation guards. A second driver (Playwright, a debugging
  port) would be a second thing to secure and to keep in step with Electron.
- An ordinary Chromium view presents itself as what it is. The app does not alter the user agent, does
  not hide automation and does not solve challenges.
- The window can be shown at any time, so the user can watch a pull or take over.

## Guards

- Only the site's hosts load in an account view. A short list of identity-provider hosts is allowed
  while the user is signing in.
- Purchase, trial and sign-up addresses are refused before any request leaves, for typed addresses,
  links, redirects and form posts alike.
- Downloads, permission prompts, pop-ups and embedded web views are refused.
- One page load at a time per account. Every load passes through pacing.

## Consequences

- The interface in `src/sites/adapter.ts` (`SiteDriver`) is small enough to implement over another
  driver later. Nothing outside `src/browser` depends on Electron's view classes.
