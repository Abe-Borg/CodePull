# CodePull

CodePull is a desktop app for turning a section selected in UpCodes into a PDF or Word document. Each saved pull records the code, edition, source, capture date, and verification results. A project plan groups pulls into a bundle and records any missing material.

## Run from source

Install Node.js 24 and npm. From the root of a fresh checkout, run the following commands. The first installation downloads the dependencies and the Electron runtime.

```sh
npm ci
npx --no-install install-electron
npm start
```

If PowerShell blocks the npm scripts on Windows, use `npm.cmd` and `npx.cmd` for these commands.

## Try it offline

Choose **New request → Open sample pull** to open §210.7 of the fictional *Field Recording Handbook*. Expand **Verification** to inspect the checks, then choose **Export PDF** or **Export DOCX**. The sample runs locally with no API key or site account.

## Capture a section

1. In **Settings → Source access**, acknowledge permission for your intended use. Go to **Accounts**, add an account, and choose **Open sign-in window**. Sign in directly to UpCodes, choose **Return to CodePull**, then **Check session**.
2. Choose **New request → Quick pull → Enter exact section** to specify the jurisdiction, code, edition, and section. Select the account and output format. Choose **Draft request**, review the target, then choose **Approve & queue**.
3. Open the job in **Pull queue**. Choose **Open source** and select the printed section heading through the end of its last subsection. Choose **Return to CodePull**, then **Capture selection**.
4. Open the saved pull and inspect the source details, verification checks, and gaps. **Refresh from site** starts a fresh capture. **Export PDF** and **Export DOCX** save a document alongside its provenance record.

The library can reuse an existing capture for the same target. The queue shows the date and review status of the specific revision used. [UpCodes access](docs/compliance/upcodes.md)

## Draft a project with Claude

Enter an Anthropic API key in **Settings**. Select **Claude Sonnet 5.5** or **Claude Opus 5.5** for quick requests and project planning, subject to the models available to your key. Under **New request → Project plan**, enter your project notes and draft the plan. You can edit the targets, address questions, and select which references to include before approval.

Claude receives the request and project notes you submit. It can search local pull metadata and propose a draft. CodePull reads selected source text and generates documents locally. **Stop planning** cancels an in-flight request and keeps your notes for editing. CodePull stores the API key with OS-backed encryption when available and otherwise keeps it in memory for the session.

Open an approved plan and choose **Export bundle** to save the available documents, an index, project facts, a gap report, and a manifest. **Save ZIP** archives an exported bundle after verifying its file inventory and hashes.

## Build and test

```sh
npm run format:check
npm run build
npm test
npm run smoke
npm run test:golden
npm run test:browser
npm run test:workflow
npm run test:review
```

The Electron checks use temporary profiles, synthetic source pages, and local fixtures. On a Linux host without a display, run each Electron command under `xvfb-run -a`.

On Windows, `npm run package` builds an unsigned x64 installer in `release/`. Use `npm run package:dir` for an unpacked desktop build. macOS and Linux packaging scripts are available for their respective build hosts. [Architecture](docs/adr/architecture.md) · [Adding a source](docs/adding-a-site.md)
