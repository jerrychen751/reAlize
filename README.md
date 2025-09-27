reAlize: AI Debugger for VS Code

Overview

- AI-assisted debugger companion for VS Code. Provides a webview control panel to: inspect call stack/variables, run debugger actions, and orchestrate an AI-generated plan that proposes steps and safe code edits.
- Tech: JavaScript (CommonJS), VS Code API, Webview UI (HTML/CSS/JS), OpenAI API.

Project Structure (current)

```text
reAlize/
├── ai.js                          # OpenAI client wrapper used by the extension
├── extension.js                   # VS Code extension entry + orchestration
├── src/
│   ├── constants/
│   │   ├── step-status.js        # Step state constants (pending/running/…)
│   │   └── webview-commands.js   # Whitelist of allowed VS Code commands from webview
│   ├── services/
│   │   └── debug-service.js      # All debug/context collection helpers
│   ├── utils/
│   │   └── path-utils.js         # getRelativePath, truncate, small helpers
│   └── webview/
│       ├── message-handler.js    # Routes webview messages to actions (AI plan, context, etc.)
│       └── webview-manager.js    # Helper to create/reveal the panel (optional, not wired yet)
├── media/                        # Webview UI assets
│   ├── webview.html
│   ├── webview.css
│   └── webview.js
├── test/                         # Showcase projects/demos for the debugger (not unit tests)
│   └── java/
├── package.json
├── eslint.config.js
├── jsconfig.json
├── CHANGELOG.md
├── README.md                     # This file
└── vsc-extension-quickstart.md   # VS Code template notes
```

What moved where (refactor notes)

- Constants

  - WEBVIEW_COMMAND_WHITELIST moved from `extension.js` → `src/constants/webview-commands.js`
  - STEP_STATUS moved from `extension.js` → `src/constants/step-status.js`

- Utilities

  - `getRelativePath` (and `truncate`) moved from `extension.js` → `src/utils/path-utils.js`

- Debugging/context logic (centralized)

  - The following helpers now live in `src/services/debug-service.js` and are used by `extension.js`:
    - `getFirstFrameContext`
    - `collectDebugInfo`
    - `getBreakpointsSnapshot`
    - `getConsoleSnapshot`
    - `getWorkspaceSnapshot`
    - `getOpenEditorsSnapshot`
    - `gatherRelevantSources`
    - `readSnippet`
    - `extractSnippetFromDocument`
    - `buildDebugContext`
  - In `extension.js`, previous inline versions were removed or replaced with minimal stubs/comments and are no longer called directly.

- Webview message routing
  - Message handling that previously lived inside `extension.js` now routes through `src/webview/message-handler.js`.
  - `MessageHandler` handles requests: `debugInfo`, `breakpoints`, `console`, `setBreakpoint`, `startPlan`, `executeStep`, `refreshContext`, `ready`.
  - `webview-manager.js` is provided to encapsulate panel creation/reveal. It’s currently optional and not fully wired; `extension.js` still sets panel HTML via `getWebviewContent`.

Current runtime flow (high level)

1. User opens the panel (command: `reAlize.open`).
2. Webview posts messages; `extension.js` delegates to `MessageHandler`.
3. `MessageHandler` uses `DebugService` to gather context/variables/call stack and `OpenAIClient` (from `ai.js`) to generate plans.
4. Results are pushed back to the webview via `postWebviewEvent`.

Collaboration guidelines

- Ownership by area

  - Webview UI: `media/` (HTML/CSS/JS)
  - Message routing: `src/webview/message-handler.js`
  - Debug/data collection: `src/services/debug-service.js`
  - Shared constants/utilities: `src/constants/*`, `src/utils/*`
  - Extension orchestration/activation: `extension.js`

- Adding new webview features
  - Define the request/command contract in `message-handler.js`.
  - UI work in `media/webview.html` and `media/webview.js`.
  - If you need runtime state, add a small method in `DebugService` and call it from the handler.

Development

- Lint: `npm run lint`
- Java showcase: `npm run java:compile` and `npm run java:run`
- VS Code: run the extension in a new Extension Development Host window.

Notes on types in a JS project

- `@types/*` devDependencies provide IntelliSense/auto-complete only. They do not affect runtime. They help editors understand Node/VS Code/OpenAI APIs while staying in JavaScript (CommonJS).

FAQ

- Why is there a `webview-manager.js` if the panel is created in `extension.js`?
  - It’s included to enable a cleaner separation later. Today we still construct HTML via `getWebviewContent` in `extension.js`; we can swap to `WebviewManager` when convenient.

# vscode-debugger-webview-js README

This is the README for your extension "vscode-debugger-webview-js". After writing up a brief description, we recommend including the following sections.

## Features

Describe specific features of your extension including screenshots of your extension in action. Image paths are relative to this README file.

For example if there is an image subfolder under your extension project workspace:

\!\[feature X\]\(images/feature-x.png\)

> Tip: Many popular extensions utilize animations. This is an excellent way to show off your extension! We recommend short, focused animations that are easy to follow.

## Requirements

If you have any requirements or dependencies, add a section describing those and how to install and configure them.

## Extension Settings

Include if your extension adds any VS Code settings through the `contributes.configuration` extension point.

For example:

This extension contributes the following settings:

- `myExtension.enable`: Enable/disable this extension.
- `myExtension.thing`: Set to `blah` to do something.

## Known Issues

Calling out known issues can help limit users opening duplicate issues against your extension.

## Release Notes

Users appreciate release notes as you update your extension.

### 1.0.0

Initial release of ...

### 1.0.1

Fixed issue #.

### 1.1.0

Added features X, Y, and Z.

---

## Working with Markdown

You can author your README using Visual Studio Code. Here are some useful editor keyboard shortcuts:

- Split the editor (`Cmd+\` on macOS or `Ctrl+\` on Windows and Linux)
- Toggle preview (`Shift+Cmd+V` on macOS or `Shift+Ctrl+V` on Windows and Linux)
- Press `Ctrl+Space` (Windows, Linux, macOS) to see a list of Markdown snippets

## For more information

- [Visual Studio Code's Markdown Support](http://code.visualstudio.com/docs/languages/markdown)
- [Markdown Syntax Reference](https://help.github.com/articles/markdown-basics/)

**Enjoy!**
