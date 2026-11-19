# UpCodes: how CodePull accesses the site, and what is still yours to decide

**This is a description of the software, not legal advice.**

## Status

| Question | Answer |
|---|---|
| What does the site say about automated access? | **It asks automated tools to stay away.** Its robots.txt turns away every automated agent except a few named search and SEO crawlers, and lists AI agents by name. Details below. |
| Have the site's terms of service been reviewed for your use? | **No.** That review is the owner's, or their counsel's. Nothing in this repository answers it. |
| What does the app do by default? | **Assisted access.** It opens nothing by itself. Automated access has to be turned on in Settings, with an acknowledgment of the site's position. |
| Has the software been run against the live site? | **No.** The reader and the queue are proven against a synthetic site in real Chromium. See [live validation](../live-validation.md). |
| Who may use the app meanwhile? | The owner, on their own subscription, at their own judgment. Do not distribute it until the rows above are settled. |

UpCodes publishes Terms of Service, linked from the footer of the site. Read the current version
there. A subscription agreement may add conditions of its own.

## What the site says about automated access

`https://up.codes/robots.txt`, read on 19 November 2026:

- The rule for every agent not named is `User-agent: *` followed by `Disallow: /`. That is the whole
  site.
- A few crawlers are let in by name: Googlebot, Bingbot, DuckDuckBot and two Ahrefs crawlers. For the
  search engines, account, payment, search and export routes stay off limits.
- A long list of AI agents and assistants follows, each disallowed, with the comment that the list is
  "technically not required given the above blanket disallow, but keeping to be explicit". Claude
  Code and the other Anthropic agents are on it.

A robots.txt file is addressed to automated agents. It is not the terms of service, and it does not
by itself say what a subscriber may do in their own signed-in browser. It does state plainly how the
site wants to be treated by software that opens its pages without a person driving.

Three consequences were drawn from it:

1. **The app starts in assisted mode.** A person opens every page. The app reads what is on the
   screen, which is what a subscriber does with their own eyes and clipboard.
2. **Automated mode is an informed choice.** Settings shows the site's position next to the switch
   and will not save "Automated" without an acknowledgment. The honest reasons to turn it on are
   that UpCodes has agreed to it for your account, or that you have decided to accept the risk to
   your account. The note at the end of this page asks them.
3. **This version was not tested against the live site by an agent.** The session that built it read
   robots.txt, found itself named there, and loaded nothing else. Live validation is for a person,
   in assisted mode.

## What the app does on the site

**Assisted mode** (the default):

- Opens nothing by itself. You navigate in the account window and press capture. The app reads the
  section you highlighted, or the requested section from the page you have open.

**Automated mode** (only after you turn it on and tick the acknowledgment in Settings):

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
  returns to the queue. This is also where the app starts.
- **Pause** on the queue does the same until you resume.
- For a build that must not drive the site at all, set `enabled: false` in
  `src/sites/upcodes/adapter.ts`. A disabled adapter is never offered or driven.

## Copyright

Code text on the site is licensed content. Pulls are for your own use under your subscription. This
repository is public and contains no licensed text: the test site and the sample document are
invented.

## Not yet confirmed against the live site

- The identity providers the sign-in page may send you to. A provider that is not on the allowed list
  is refused and reported, not opened. (robots.txt does confirm that the site has `/login`,
  `/sign-up`, `/billing` and `/payment` routes. The last three, and the others it lists for accounts
  and purchases, cannot load in the app.)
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
> PDF and Word files, for my own project work. I have seen that your robots.txt asks automated agents
> not to access the site, so I am asking before I let the tool open pages by itself. Today I use it
> only on pages I open by hand. I would like to confirm whether the automated use is acceptable to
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
