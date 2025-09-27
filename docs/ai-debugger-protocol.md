# AI Debugger Exchange Protocol

This document proposes a JSON-based protocol that a VS Code AI debugger extension can use to communicate with a large language model (LLM) agent. The goal is to standardise how debugging context and actions are exchanged so the AI can triage issues, inspect runtime state, suggest code edits, and orchestrate reruns safely.

## 1. Message Envelope

Every message exchanged between the extension and the AI should be wrapped in a common envelope so both sides can route, correlate, and version messages.

```json
{
  "protocolVersion": "1.0",
  "sessionId": "uuid-or-random-string",
  "messageId": "unique-message-id",
  "timestamp": "2024-05-30T18:32:12.512Z",
  "role": "extension" | "ai",
  "type": "DebugRequest" | "PlanResponse" | "ExecutionReport" | "ApprovalRequest" | "ApprovalResponse" | "FollowUp" | "SessionSummary",
  "payload": { /* message-type-specific content */ }
}
```

- **sessionId**: Stays constant throughout one debugging conversation. Lets the AI build long-term context.
- **messageId**: Unique per message to support retries.
- **type**: Determines the schema of `payload`.

## 2. Debug Request (Extension → AI)

Sent when the user starts a debugging conversation or when new context is available for an ongoing one.

```json
{
  "type": "DebugRequest",
  "payload": {
    "userRequest": {
      "summary": "Why is variable x null here?",
      "detailedPrompt": "User typed message or expanded description"
    },
    "entryPoint": {
      "command": "npm test",
      "args": ["--watch=false"],
      "cwd": "/workspace/project",
      "env": { "NODE_ENV": "test" }
    },
    "workspace": {
      "root": "/workspace/project",
      "git": {
        "branch": "feature/ai-debugger",
        "status": "clean"
      },
      "relevantFiles": [
        {
          "path": "src/foo.js",
          "language": "javascript",
          "selection": { "startLine": 10, "endLine": 80 },
          "content": "... snippet limited to <= 4000 chars ...",
          "reason": "File that declares variable x"
        },
        {
          "path": "src/foo.test.js",
          "selection": null,
          "content": "...",
          "reason": "Test failing due to null"
        }
      ],
      "openEditors": ["src/foo.js", "src/foo.test.js"]
    },
    "runtimeState": {
      "lastRun": {
        "timestamp": "2024-05-30T18:10:02.231Z",
        "exitCode": 1,
        "stdout": "AssertionError: x should not be null",
        "stderr": "",
        "callStack": [
          {
            "function": "processValue",
            "location": { "file": "src/foo.js", "line": 42, "column": 7 }
          }
        ],
        "variables": [
          {
            "scope": "local",
            "name": "x",
            "type": "object",
            "value": null,
            "preview": null
          }
        ]
      }
    },
    "history": [
      {
        "stepId": "step-1",
        "action": "run",
        "result": "exit-code-1",
        "notes": "Initial run before involving AI"
      }
    ]
  }
}
```

### Notes

- `relevantFiles` should contain only the slices of code the AI needs; keep snippets small to control token usage. Each snippet carries a `reason` to help the AI understand why it is included.
- `runtimeState` is optional for the first message but should be included after each execution or breakpoint stop.
- `history` tracks steps the user or AI already performed so the model can avoid loops.

## 3. Plan Response (AI → Extension)

The AI replies with a plan: a series of labelled steps. Each step instructs the extension to perform an action or request approval.

```json
{
  "type": "PlanResponse",
  "payload": {
    "summary": "Investigate why x is null by inspecting initializer and rerunning failing test",
    "steps": [
      {
        "stepId": "plan-1",
        "title": "Inspect initializer of x",
        "action": "setBreakpoint",
        "details": {
          "file": "src/foo.js",
          "line": 36,
          "column": 5,
          "condition": null
        },
        "userMessage": "Adding a breakpoint before x is assigned to inspect the value",
        "onCompletion": {
          "notify": true,
          "expect": "breakpoint-hit"
        }
      },
      {
        "stepId": "plan-2",
        "title": "Run failing test",
        "action": "run",
        "dependsOn": ["plan-1"],
        "details": {
          "command": "npm test",
          "args": ["-- foo.test.js"],
          "cwd": "/workspace/project"
        },
        "userMessage": "Running targeted test to hit the breakpoint",
        "onCompletion": {
          "notify": true,
          "expect": "breakpoint-hit"
        }
      },
      {
        "stepId": "plan-3",
        "title": "Propose fix for null x",
        "action": "edit",
        "dependsOn": ["plan-2"],
        "requiresApproval": true,
        "details": {
          "file": "src/foo.js",
          "patch": "@@\n- const x = input.value;\n+ const x = input?.value ?? defaultValue;\n",
          "rationale": "Ensure x defaults when input is missing"
        },
        "userMessage": "Proposing a change to guard against missing input",
        "onCompletion": {
          "notify": true,
          "expect": "rerun"
        }
      }
    ]
  }
}
```

### Action Types

| Action          | Expected Details                                                     | Result Expectation                                     |
|-----------------|----------------------------------------------------------------------|--------------------------------------------------------|
| `setBreakpoint` | `{ file, line, column?, condition? }`                                | Extension sets breakpoint and reports success/failure. |
| `removeBreakpoint` | `{ file, line, column? }`                                         | Remove previously set breakpoint.                      |
| `run`           | `{ command, args[], cwd, env? }`                                     | Run process; respond with `ExecutionReport`.           |
| `step` / `continue` | `{ requestId? }`                                                | Continue debugger until next stop or termination.      |
| `inspect`       | `{ expressions[], frameId? }`                                        | Evaluate expressions; respond with results.            |
| `edit`          | `{ file, patch, rationale }`, must include `requiresApproval`.       | Prompt user before applying patch.                     |
| `message`       | `{ severity: "info"|"warning"|"error", text }`                    | Display message only.                                  |
| `gatherInfo`    | `{ prompt: "Ask user..." }`                                         | Ask user for clarification.                            |

`dependsOn` ensures ordering and lets the extension detect when prerequisites fail.

## 4. Execution Report (Extension → AI)

Sent after executing a plan step (run, step, inspect, etc.) or when a breakpoint is hit.

```json
{
  "type": "ExecutionReport",
  "payload": {
    "stepId": "plan-2",
    "status": "breakpoint-hit", // "success" | "breakpoint-hit" | "error" | "terminated"
    "description": "Breakpoint hit in src/foo.js:36",
    "runtime": {
      "processId": 12345,
      "exitCode": null,
      "stdout": "... truncated ...",
      "stderr": "",
      "callStack": [
        {
          "frameId": "frame-1",
          "function": "processValue",
          "location": { "file": "src/foo.js", "line": 36, "column": 7 }
        }
      ],
      "scopes": [
        {
          "frameId": "frame-1",
          "scope": "Locals",
          "variables": [
            {
              "name": "x",
              "type": "object",
              "value": "null",
              "preview": null
            },
            {
              "name": "input",
              "type": "object",
              "value": "{ value: undefined }",
              "preview": "{ value: undefined }"
            }
          ]
        }
      ]
    },
    "artifacts": [
      {
        "type": "log",
        "label": "Test output",
        "path": "/tmp/run-logs/npm-test.log"
      }
    ],
    "history": [
      {
        "stepId": "plan-1",
        "status": "success",
        "notes": "Breakpoint set successfully"
      }
    ]
  }
}
```

Include any information the AI needs to decide next steps, such as variable snapshots or evaluation results. Attach large logs or dumps as artifacts and, when possible, provide truncated previews in the message body.

## 5. Approval Flow for Code Changes

When the AI wants to modify code, it must set `requiresApproval: true`. The extension responds with an `ApprovalRequest` to the user interface. After the user approves or rejects, the extension informs the AI.

### Approval Request (Extension → User & AI)

```json
{
  "type": "ApprovalRequest",
  "payload": {
    "stepId": "plan-3",
    "title": "Proposed fix for null x",
    "rationale": "Ensure x defaults when input is missing",
    "diff": "@@\n- const x = input.value;\n+ const x = input?.value ?? defaultValue;\n",
    "userPrompt": "Allow AI to apply this change?"
  }
}
```

### Approval Response (Extension → AI)

```json
{
  "type": "ApprovalResponse",
  "payload": {
    "stepId": "plan-3",
    "approved": true,
    "userComment": "Looks good"
  }
}
```

If `approved` is false, the AI should adjust its plan or ask clarifying questions.

## 6. Follow-up Requests (AI → Extension)

The AI can refine its plan based on new data by sending follow-up messages. These can introduce new steps or update existing ones.

```json
{
  "type": "FollowUp",
  "payload": {
    "summary": "Breakpoint shows x is null because input is undefined. Need to inspect caller.",
    "newSteps": [
      {
        "stepId": "plan-4",
        "title": "Inspect caller",
        "action": "setBreakpoint",
        "details": {
          "file": "src/controller.js",
          "line": 88
        },
        "userMessage": "Adding breakpoint at caller to track input"
      }
    ],
    "cancelSteps": [],
    "updateSteps": [
      {
        "stepId": "plan-2",
        "onCompletion": {
          "notify": true,
          "expect": "terminated"
        }
      }
    ]
  }
}
```

## 7. Session Summary (Either Direction)

At the end of a debugging session, either side can send a `SessionSummary` to record what happened. The extension may use it to show a final report; the AI can ask the extension to persist it for future runs.

```json
{
  "type": "SessionSummary",
  "payload": {
    "outcome": "fixed",
    "notes": "Added null guard and reran tests; all passing.",
    "steps": [
      { "stepId": "plan-1", "status": "success" },
      { "stepId": "plan-2", "status": "success" },
      { "stepId": "plan-3", "status": "success" }
    ],
    "attachments": [
      {
        "type": "commit",
        "id": "abc123",
        "message": "Fix null x by adding default"
      }
    ]
  }
}
```

## 8. User-Facing Status Updates

For each step, the extension should display the `userMessage` so users see a timeline such as "Adding a breakpoint and inspecting value". The extension can augment the step with progress information (`startedAt`, `completedAt`, and `status`).

```json
{
  "stepId": "plan-1",
  "status": "in-progress",
  "startedAt": "2024-05-30T18:35:11.821Z"
}
```

## 9. Prompt Construction Guidelines

- Combine the `userRequest`, snippets from `workspace.relevantFiles`, and recent `ExecutionReport` objects into the prompt. Provide rationale for each snippet.
- Include prior steps and their outcomes to avoid repeated work. You can summarise history for brevity.
- Use structured sections in the prompt: **Problem**, **Context**, **Recent Actions**, **Runtime State**, **Task**.
- Ask the model to respond strictly using the JSON schema defined above.

### Example Prompt Snippet

```
Problem:
- User question: Why is variable x null here?

Context:
- File src/foo.js (reason: declaration of x):
<code block>
...

Recent Actions:
- plan-1: set breakpoint at src/foo.js:36 (status: success)

Runtime State:
- Last run exitCode=1, breakpoint hit at src/foo.js:36
- Locals: x=null, input={ value: undefined }

Task:
- Propose next steps in JSON using PlanResponse schema.
```

## 10. Extensibility Considerations

- Support binary blobs via `artifacts` referencing temporary file paths or URIs.
- Allow `metadata` field on all payloads for implementation-specific data.
- Consider compression for large snippets.
- Optionally include `tokenBudget` hints so the AI can prioritise context.

## 11. Error Handling

If either side cannot parse a message, reply with a `PlanResponse` or `ExecutionReport` containing an `action: "message"` with severity `error`, e.g.

```json
{
  "type": "ExecutionReport",
  "payload": {
    "stepId": null,
    "status": "error",
    "description": "Failed to parse AI response: missing steps array"
  }
}
```

This lets the conversation recover gracefully.

---

This protocol keeps all messages JSON-serialisable in JavaScript while enabling complex debugging workflows, clear user messaging, and safe code modifications with explicit approvals.
