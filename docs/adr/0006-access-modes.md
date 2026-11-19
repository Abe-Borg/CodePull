# 6. One way of working: the app opens the pages itself

**Status:** accepted. Revised a second time on 19 November 2026, on the owner's decision.

## Context

The plan describes an automated product: the user asks, the app navigates and pulls. It also asked
for an assisted mode in case the site does not permit automation, and left the reading of the
site's terms to the owner.

The first build shipped assisted mode only. The rebuild added automated pulls and kept both. After
the site's robots.txt was read (it disallows the whole site for every automated agent that is not a
named search or SEO crawler, and lists AI agents by name; details in
[docs/compliance/upcodes.md](../compliance/upcodes.md)), the previous version of this decision made
assisted the default and automated an opt-in behind an acknowledgment.

The owner then decided that assisted mode is not an option: the people using the app want to start
a batch and walk away. That is the product.

## Decision

- **The app opens the pages itself.** There is no access-mode setting. The queue opens pages in the
  user's own signed-in session, at the pace of one careful person, and pulls what they approved.
- **The site's position is stated, once, where the user agrees to use the site.** The source-access
  notice, accepted before anything touches the site, says that UpCodes' robots.txt asks automated
  tools not to access it, and that the risk to the account is the user's. Nothing touches the site
  before it is accepted; withdrawing it stops every pull at once.
- **Capture by hand stays as a recovery**, not a mode: for a pull the app could not read, and for a
  waiting pull while the queue is paused.
- Settings stored by the previous version (`automationMode`, `automationAcknowledged`) are read
  without those keys.

## Why

- The value of the product is unattended pulling. A mode in which every pull waits for a person is
  the old manual workflow.
- The risk falls on the user's own subscription, and the user is told so before the first page load.
  The decision to accept it is theirs and the owner's.
- Everything that keeps the app polite applies in full: pacing below everything, stops it never works
  around, no account switching.

## Limits that hold regardless

- No purchases, trials or sign-ups. Those addresses cannot load.
- No account rotation. A job stays with its account.
- No way around a paywall, a human check, a verification code or a rate limit. Each one stops the
  account, and a human check or rate limit stops every account on the site. An expired session is
  answered once with the user's saved password, if they saved one ([decision 4](0004-secrets.md)),
  and otherwise stops the account.
- No altered user agent, no proxies, no parallel tabs, no crawling beyond what the user queued.
- The library is local. There is no sharing or upload feature.

## What is not decided here

Whether the site's terms permit automated access for the owner's use. This repository records what
the site says to automated agents and what the software does, so that the owner, or their counsel,
can make that call. A build that must not drive the site at all can set `enabled: false` on the
adapter.

## A rule for whoever works on this code

Do not load pages from the live site in an automated development session to "see what the markup
looks like". The site has asked agents not to, and names Claude Code. Page structure is learned from
a person's own session, through the app's text-free page outline (Accounts → Save page outline), and
reproduced with invented words in the synthetic test site.
