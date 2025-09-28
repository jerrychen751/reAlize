# reAlize: An Intelligent Debugger

### Smarter Debugging. Faster Development.

**reAlize** is an AI debugging assistant that lives in VS Code’s Debug panel. It reads runtime context (variables, call stack, breakpoints), analyzes your code, and proposes safe, precise edits you can apply instantly.

## ✨ Key Features

- 🧠 **Context‑aware analysis:** Uses live debugger context to understand the root cause, not just the symptom.
- 🚀 **Proactive code scanning:** Surfaces potential issues before you hit Run.
- 🧩 **Iterative learning:** Adds and follows breakpoints to learn execution flow and refine suggestions.
- ✅ **High‑accuracy edits:** Generates minimal, targeted changes powered by `diff-match-patch`.
- 🛠️ **Seamless integration:** Works inside VS Code’s built-in Debug view.
- ⚡ **Fast feedback loops:** Get explanations and suggested fixes in seconds.

## 🎬 How It Works

1. **Ask for help:** Paste an error or describe the issue in the reAlize panel.
2. **AI analysis:** reAlize inspects the code and debugger state, then outlines a plan.
3. **Apply the fix:** Review the suggested change and apply it with confidence.

## 🚀 Getting Started

### Option A: From Marketplace (if available)

1. Open Extensions in VS Code and search for "reAlize: AI Debugger".
2. Install and reload.

### Option B: Local (Development)

Requirements:

- VS Code ≥ 1.70
- Node.js ≥ 18
- An OpenAI API key

Steps:

1. Clone the repo and install dependencies:
   ```bash
   git clone https://github.com/your-org/realize.git
   cd realize
   npm install
   ```
2. Press F5 in VS Code (Run Extension) to open an Extension Development Host.
3. In the Dev Host, run the command: "reAlize: Update OpenAI API Key".
4. Open the Debug view (Cmd/Ctrl+Shift+D) and run your program.
5. Run: "reAlize: Open Debugger Webview" to start using the assistant.

## 🧭 Commands

- reAlize: Open Debugger Webview (`reAlize.open`)
- reAlize: Gather Debug Info (`reAlize.gatherDebugInfo`)
- reAlize: Reset Proactive Backoff (`reAlize.resetProactiveBackoff`)
- reAlize: Update OpenAI API Key (`reAlize.updateApiKey`)

## ⚙️ Settings

These settings are available in VS Code (search for "reAlize") or add them to `settings.json`:

```json
{
  "reAlize.filterGlobalRuntime": true,
  "reAlize.globalRuntimeDenyList": [
    "global",
    "globalThis",
    "process",
    "Buffer",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval"
  ],
  "reAlize.proactiveChecks.enabled": false,
  "reAlize.proactiveChecks.intervalMs": 30000,
  "reAlize.proactiveChecks.similarityThreshold": 0.7,
  "reAlize.proactiveChecks.maxBackoffLevel": 10,
  "reAlize.proactiveChecks.resetThresholdMs": 300000,
  "reAlize.debug.autoFollowBreakpoints.enabled": true,
  "reAlize.debug.promptOnBreakpoint": true,
  "reAlize.debug.autoFollowBreakpoints.minIntervalMs": 2000
}
```

## 🏗️ Technical Architecture

- **Extension engine:** Bridges the VS Code Debugger, the webview UI, and the AI backend.
- **Webview UI:** Interactive panel for prompts, explanations, and suggested changes.
- **AI backend:** Uses OpenAI via `openai` to reason about code and propose safe edits.

## 💡 Why reAlize

We’re building the Copilot for debugging—an assistant focused on diagnosing and fixing issues so you can spend more time shipping.

## 🙌 Acknowledgments

Built with the VS Code API, `diff-match-patch`, and the OpenAI SDK.
