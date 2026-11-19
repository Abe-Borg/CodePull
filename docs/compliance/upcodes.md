# UpCodes: how CodePull accesses the site, and what is still yours to decide

**This is a description of the software, not legal advice.**

## Status

| Question | Answer |
|---|---|
| Have the site's terms been reviewed for automated access? | **No.** That review is the owner's, or their counsel's. Nothing in this repository answers it. |
| Has the software been run against the live site? | **Not by the people who built this version.** The build environment could not reach the site. The reader and the queue are proven against a synthetic site in real Chromium. See [live validation](../live-validation.md). |
| Who may use the app meanwhile? | The owner, on their own subscription, at their own judgment. Do not distribute it until the two rows above are settled. |

UpCodes publishes Terms of Service, linked from the footer of the site. Read the current version
there. A subscription agreement may add conditions of its own.

## What the app does on the site

**Automated mode** (the default, after you accept the notice in Settings):

- Opens code pages in a Chromium window that belongs to one of your accounts, with the session you
  created by signing in by hand.
- Loads one page at a time per account. Between page loads it waits 12 seconds plus a random 0 to 8
  seconds. It loads at most 40 pages an hour and 250 a day per account. You can lower these. You
  cannot raise them past 6 seconds, 120 an hour and 600 a day.
- Reads the section you asked for from the rendered page. A chapter page holds many sections, so
  several pulls from one chapter usually cost one page load.
- Reads a jurisdiction's list of codes and a code's contents page when it needs them, and remembers
  them for a week.
- Opens only pages that serve your own queue. It does not crawl. By itself it can load three kinds
  of page: a code, one of its chapters, and a jurisdiction's list of codes.
- Stops an account after three pulls in a row that could not be read, and rests an account's queue
  for ten minutes after three failed page loads in a row.

**Assisted mode:**

- Opens nothing by itself. You navigate in the account window and press capture. The app reads the
  section you highlighted, or the requested section from the page you have open.

## What the app never does, in either mode

- Buy, start a trial, sign up or upgrade. Addresses for those cannot load in an account window.
- Type or store your site password, or read your cookies.
- Switch accounts to get past a limit. A job stays with the account you gave it. Only you can move a
  stopped job, one at a time, and the move is logged.
- Work around a paywall, a verification challenge, a rate limit or an expired session. Each of these
  stops the account and tells you why. A challenge or a rate limit stops every account on the site
  until you resume.
- Change its user agent, hide that it is a desktop app, use proxies or open parallel tabs.
- Upload, share or sync what it pulled. The library is a folder on your machine.

## What leaves your machine

| To | What |
|---|---|
| UpCodes | Ordinary page requests, in your session |
| Anthropic (only if you add an API key and make a plain-language request or a project plan) | Your request or project text; tool arguments; section numbers, heading outlines, counts and warnings. Not the section text, unless you set text sharing to "excerpts" |
| Nobody else | No telemetry, no crash reports, no update checks |

## Turning it off

- **Settings → Source access → Assisted** stops all automatic navigation at once. The pull in flight
  returns to the queue.
- **Pause** on the queue does the same until you resume.
- For a build that must not drive the site at all, set `enabled: false` in
  `src/sites/upcodes/adapter.ts`. A disabled adapter is never offered or driven.

## Copyright

Code text on the site is licensed content. Pulls are for your own use under your subscription. This
repository is public and contains no licensed text: the test site and the sample document are
invented.

## Not yet confirmed against the live site

- The sign-in address and the identity providers the sign-in page may send you to. A provider that is
  not on the allowed list is refused and reported, not opened.
- The wording the site uses for paywall, challenge and rate-limit pages. The detectors use general
  patterns and the HTTP status.
- How every code prints its headings. Two structures are handled (semantic headings and bold run-in
  headings). Anything else is reported as "not printed on the page", never guessed at.

## A note you can send to ask for permission

Fill in the brackets. Whether and when to send it is your decision.

> Subject: Permission request: desktop tool for personal use of my subscription
>
> Hello,
>
> I am a [role] at [company] and a paying subscriber ([account email]). I use a desktop tool on my own
> computer that opens code sections in my own signed-in session and saves the sections I ask for as
> PDF and Word files, for my own project work. I would like to confirm that this use is acceptable to
> you, or learn what conditions apply.
>
> How it behaves:
> - One user, my own account, on my own machine. Nothing is shared, uploaded or redistributed.
> - One page at a time, with at least 12 seconds between pages, and no more than 40 pages an hour and
>   250 a day.
> - It only opens pages for sections I have asked for. It does not crawl.
> - It stops on any sign-in prompt, paywall, verification challenge or rate limit and waits for me.
> - It never purchases, signs up or changes accounts.
>
> If you offer an API or another supported way to do this, I would prefer to use it. If you would like
> lower limits, I can set them.
>
> Thank you,
> [name]
