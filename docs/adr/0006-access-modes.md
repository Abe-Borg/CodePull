# 6. Two access modes; assisted is the default, automated is an informed opt-in

**Status:** accepted. Revised on 19 November 2026 after reading the site's robots.txt.

## Context

The plan describes an automated product: the user asks, the app navigates and pulls. It also requires
an assisted mode in case the site does not permit automation, and it leaves the reading of the site's
terms to the owner. An earlier build shipped assisted mode only. The owner then directed that the
automated product be built.

Both modes were built and tested. The first version of this decision made automated the default,
behind a general acknowledgment.

Then the site's robots.txt was read. It disallows the whole site for every automated agent that is
not a named search or SEO crawler, and it lists AI agents by name as disallowed, Claude Code among
them. The details are in [docs/compliance/upcodes.md](../compliance/upcodes.md).

## Decision

- **Assisted is the default.** Nothing navigates by itself. The user opens the page; the app reads
  the section they highlighted, or the requested section from the page they opened, when they press
  capture.
- **Automated is available, as an informed opt-in.** The queue opens pages, at the pace of one careful
  person, in the user's own session. Settings shows the site's position beside the switch. Automated
  cannot be saved without ticking an acknowledgment, and a stored "automated" without the
  acknowledgment is read as assisted.

The switch is in Settings. Turning automated off takes effect at once and stops the pull in flight.

## Why

- A site that says "no automated agents" should not meet one by default. A tool should do what the
  site forbids only when its user has decided to, knowing what the site says.
- The risk falls on the user's own subscription. They are the one who can weigh it, ask the site for
  permission, or decline.
- Assisted mode loses little for single pulls: opening a chapter and pressing capture reads the
  requested section without highlighting anything. The saving from automation is in large batches.
- The plan itself says to fall back to assisted-first when automation is not permitted.

## Limits that hold in both modes

- No purchases, trials or sign-ups. Those addresses cannot load.
- No account rotation. A job stays with its account.
- No way around a paywall, a human check, a rate limit or an expired session. Each one stops the
  account, and a human check or rate limit stops every account on the site.
- No altered user agent, no proxies, no parallel tabs, no crawling beyond what the user queued.
- The library is local. There is no sharing or upload feature.

## What is not decided here

Whether the site's terms permit automated access for the owner's use. This repository records what
the site says to automated agents and what the software does, so that the owner, or their counsel,
can make that call. If the answer is no, leave the app in assisted mode, or set `enabled: false` on
the adapter for a build that must not drive the site at all.

## A rule for whoever works on this code

Do not load pages from the live site in an automated session to "see what the markup looks like".
The site has asked agents not to. Page structure is learned from a person's own session, through the
app's text-free page outline (Accounts → Save page outline), and reproduced with invented words in
the synthetic test site.
