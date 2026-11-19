# 6. Two access modes; automated is the default, behind an acknowledgment

**Status:** accepted by the owner's direction. The review of the site's terms is still the owner's to do.

## Context

The plan describes an automated product: the user asks, the app navigates and pulls. It also requires
an assisted mode in case the site's terms do not permit automation, and it leaves the reading of
those terms to the owner. An earlier build shipped assisted mode only.

## Decision

Both modes are built and tested.

- **Automated** (default). The queue opens pages, at the pace of one careful person, in the user's own
  session. Nothing runs until the user has read and accepted the site-access notice in Settings.
- **Assisted.** Nothing navigates by itself. The user opens the page; the app reads the section they
  highlighted, or the requested section from the page they opened, when they press capture.

The switch is in Settings. It takes effect at once and stops the queue.

## Limits that hold in both modes

- No purchases, trials or sign-ups. Those addresses cannot load.
- No account rotation. A job stays with its account.
- No way around a paywall, a challenge, a rate limit or an expired session. Each one stops the
  account, and a challenge or rate limit stops every account on the site.
- No altered user agent, no proxies, no parallel tabs, no crawling beyond what the user queued.
- The library is local. There is no sharing or upload feature.

## What is not decided here

Whether the site's terms permit automated access for the owner's use. This repository records the
behaviour of the software so that the owner, or their counsel, can make that call. See
[docs/compliance/upcodes.md](../compliance/upcodes.md). If the answer is no, choose assisted mode, or
set `enabled: false` on the adapter for a build that must not drive the site at all.
