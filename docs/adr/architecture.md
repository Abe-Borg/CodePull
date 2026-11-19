# CodePull architecture

## Desktop workspace

Electron's main process owns SQLite, the local artifact library, file dialogs, and Anthropic API calls. A React renderer accesses these services through the typed preload bridge. The renderer and the separate UpCodes view run with context isolation and Chromium sandboxing. [Workspace service](../../src/main/workspace.ts) · [Bridge interface](../../src/shared/bridge.ts)

## Planning and capture

Natural-language requests use Claude to look up saved pull metadata and propose an editable plan. A user approves targets before they enter the pull queue. Exact section requests can produce drafts locally. The app validates outbound planning data for recognized credential patterns and stores the Anthropic key with Electron's secure storage when available. The fallback keeps the key in memory for the session. [Planner](../../src/agent/planner.ts)

Each UpCodes account has a persistent browser partition. The user signs in, navigates, selects the section, and initiates capture. An isolated Chromium world reads the selected range, including visible text, structure, and formatting. CodePull compares the resulting blocks with independently observed selection text and records unresolved omissions as gaps. [Source adapter](../../src/browser/index.ts) · [UpCodes access](../compliance/upcodes.md)

## Rendering and verification

The section tree supplies the input for both document formats. Chromium prints its HTML representation to PDF. The Word renderer writes styled paragraphs, list labels, and table cells to DOCX. The verifier checks the resulting PDF text and Word XML before the library publishes the pull. Stored revisions carry their own source details and review status. [Document pipeline](../../src/document/index.ts) · [Verification](../../src/document/verify.ts) · [Library](../../src/main/library.ts)
