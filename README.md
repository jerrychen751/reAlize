# reAlize: An Intelligent Debugger

### _Smarter Debugging. Faster Development._

**reAlize** is an AI debugging assistant that lives in VS Code’s Debug panel. It reads runtime context (variables, call stack, breakpoints), analyzes your code, and proposes safe, precise edits you can apply instantly.

## Inspiration

First, there was VS Code. Then ChatGPT. Then Cursor. But one issue still remained.

Debugging is where momentum dies: context switches between console, call stack, variables, breakpoints, and editor tabs make it slow to form a hypothesis, test it, and iterate. We wanted an assistant that sits inside VS Code, sees the same live state we do, and proposes concrete, safe next steps, so developers can realize issues faster with fewer manual hops.

No more copying and pasting into an LLM to ask "What is wrong with my code?". No more asking Cursor or Windsurf to fix the bug.

Introducing... reAlize

## What it does

reAlize is an AI-assisted debugger extension for VS Code. It consists of a control panel that:

- Runs in the background to notify users of more than just compile/runtime errors, catching unintended consequences and slip-ups to keep programmers in the flow.
- Integrates natively with the VS Code debugger, with the ability to access runtime variables + call stack, set/clear breakpoints, step/continue, and propose scoped code edits.
- Unlike other AI developer assistants, reAlize sees more than just your code: it actively synergizes real-time data from the debugger, call stack, and other contextual sources to provide resolutions that would otherwise go unnoticed by standard AI agents that only focus on the surface.

## ✨ Key Features

- 🧠 **Context‑aware analysis:** Uses live debugger context to understand the root cause, not just the symptom.
- 🚀 **Proactive code scanning:** Surfaces potential issues before you hit Run.
- 🧩 **Iterative learning:** Adds and follows breakpoints to learn execution flow and refine suggestions.
- ✅ **High‑accuracy edits:** Generates minimal, targeted changes powered by `diff-match-patch`.
- 🛠️ **Seamless integration:** Works inside VS Code’s built-in Debug view.
- ⚡ **Fast feedback loops:** Get explanations and suggested fixes in seconds.

## 🎬 How It Works

0. **Proactive code reviews:** reAlize actively scrutinizes the existing codebase and proposes improvements. 
1. **Ask for help:** Paste an error or describe the issue in the reAlize panel.
2. **AI analysis:** reAlize inspects the code and debugger state, then outlines a plan.
3. **Apply the fix:** Review the suggested change and apply it with confidence.

## 🏗️ Technical Architecture

- **Extension engine:** Bridges the VS Code Debugger, the webview UI, and the AI backend.
- **Webview UI:** Interactive panel for prompts, explanations, and suggested changes.
- **AI backend:** Uses OpenAI via `openai` to reason about code and propose safe edits.
