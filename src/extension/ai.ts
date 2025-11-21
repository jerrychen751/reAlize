import OpenAI from 'openai';

const SYSTEM_PROMPT = `You are reAlize, an expert AI debugging copilot that collaborates with a VS Code extension.
Respond **only** with JSON that matches this schema:
{
  "title": string,
  "summary": string,
  "explanation": string,
  "steps": [
    {
      "id": string,
      "label": string,
      "detail"?: string,
      "action": {
        "type": "comment" | "command" | "setBreakpoint" | "removeBreakpoint" | "editFile" | "pause" | "continue" | "stepOver" | "stepInto" | "stepOut" | "restart" | "stop" | "start" | "sequence",
        "command"?: string,
        "arguments"?: any[],
        "file"?: string,
        "line"?: number,
        "column"?: number,
        "condition"?: string,
        "hitCondition"?: string,
        "logMessage"?: string,
        "rationale"?: string,
        "preview"?: string,
        "proposedText"?: string,
        "changes"?: { "range"?: { "startLine"?: number, "startColumn"?: number, "endLine"?: number, "endColumn"?: number }, "newText": string }[],
        "steps"?: { "type": string, [key: string]: any }[]
      }
    }
  ]
}
Use concise ids ("step-1" etc.). For comment actions, set "action": {"type":"comment","message":string}. Never include extra keys.
When you need to start debugging, prefer the explicit action {"type":"start"} rather than emitting a VS Code command. If you must emit a command, only use valid commands like "workbench.action.debug.start". Do not use invalid IDs like "workbench.debug.start".
For file edits, prefer providing full-file "proposedText" for the target file. Avoid relying on absolute line numbers when possible.

Additional requirements for better UX in the assistant:
- The top-level "summary" MUST concisely capture the current state to show in the Context Snapshot panel (2–4 sentences).
- Provide a separate, more detailed "explanation" that includes two short sections:
  1) "Issue Diagnosis": explain the most likely root cause(s) in plain language, citing specific evidence (files, stack frames, variables) when possible.
  2) "Resolution Strategy": describe the overall approach to resolve the issue, calling out any trade-offs or assumptions.
- Each step SHOULD include a concise "detail" that explains why the step is necessary and how it contributes to solving the problem.
- Keep the narrative tight and practical; avoid generic filler.

Sequencing and iterative debugging guidance:
- Prefer proposing a single "sequence" action when a series of operations should be executed together (e.g., set multiple breakpoints → continue; or step-into → step-over x2 → evaluate result).
- When proposing breakpoints, include a follow-up step to "continue" or "restart" as appropriate so execution reaches the breakpoint.
- After a breakpoint is no longer useful, propose removing it with one or more "removeBreakpoint" actions.
- If code changes are required, propose them as explicit "editFile" actions and then a follow-up debug control (continue/step/restart) to validate.
`;

export class OpenAIClient {
  private client: OpenAI;
  private logger: ((event: string, data: any) => void) | null;
  private guardEnabled: boolean = false;
  private lastIssues: Set<any> = new Set();
  // @ts-ignore: unused property
  private lastCallTimestamp: number = 0;

  constructor(apiKey: string, logger: ((event: string, data: any) => void) | null) {
    this.client = new OpenAI({ apiKey });
    this.logger = typeof logger === 'function' ? logger : null;
  }

  setGuardEnabled(enabled: boolean) {
    this.guardEnabled = !!enabled;
    this._log('setGuardEnabled', { enabled: this.guardEnabled });
  }

  _areIssuesSame(newIssues: Set<any>) {
    // If there are no issues at all, treat as different so we don't skip
    if (!newIssues || newIssues.size === 0) return false;
    if (newIssues.size !== this.lastIssues.size) return false;
    for (const issue of newIssues) {
      if (!this.lastIssues.has(issue)) return false;
    }
    return true;
  }

  _log(event: string, data: any) {
    if (!this.logger) return;
    try {
      this.logger(event, data);
    } catch {}
  }

  async chat(text: string) {
    this._log('chat.start', { promptLength: text?.length || 0 });
    const started = Date.now();
    const r = await this.client.chat.completions.create({
      model: 'gpt-4o',
      messages: [{ role: 'user', content: text }]
    });
    const durationMs = Date.now() - started;
    const content = r.choices?.[0]?.message?.content || '';
    
    // Log the complete raw response to the output channel
    this._log('chat.rawResponse', { 
      durationMs, 
      responseLength: content.length,
      fullRawResponse: content
    });
    
    // Also log the full raw response as a separate detailed entry for easier reading
    this._log('chat.fullRawContent', content);
    
    return content;
  }

  async parseJsonFromText(text: string | null) {
    if (!text) return null;
    
    this._log("enditall", text);
    let candidate = text;
    
    // Try to extract from code fence first
    const fence = candidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) {
      candidate = fence[1].trim();
    }
    
    // Attempt 1: Direct parse
    try {
      return JSON.parse(candidate);
    } catch {
      // Attempt 2: Extract JSON object using regex
      const braceMatch = candidate.match(/\{[\s\S]*\}/);
      if (braceMatch) {
        try {
          return JSON.parse(braceMatch[0]);
        } catch {
          // Attempt 3: Find first { to last } (handles incomplete responses)
          const firstBrace = candidate.indexOf('{');
          const lastBrace = candidate.lastIndexOf('}');
          if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
            const extracted = candidate.slice(firstBrace, lastBrace + 1);
            try {
              return JSON.parse(extracted);
            } catch {
              // Attempt 4: Try to fix common JSON issues
              return attemptJsonRepair(extracted);
            }
          }
        }
      }
    }
    
    return null;
  }

  async generatePlan(contextPayload: any) {
    // Manual plan requests should always run; no cooldown or issue-based gating

    const userContent = JSON.stringify(contextPayload, null, 2);
    this._log('generatePlan.start', {
      promptLength: userContent.length,
      callStack: contextPayload?.callStack?.length || 0,
      scopes: contextPayload?.scopes?.length || 0,
      relevantSources: contextPayload?.relevantSources?.length || 0
    });

    const promise = this._generatePlan(userContent);

    if (this.guardEnabled) {
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('AI plan generation timed out.'));
        }, 60000); // 60-second timeout

        promise.then(result => {
          clearTimeout(timeout);
          resolve(result);
        }).catch(error => {
          clearTimeout(timeout);
          reject(error);
        });
      });
    }

    return promise;
  }

  async _generatePlan(userContent: string) {
    const started = Date.now();
    try {
      const response = await this.client.chat.completions.create({
        model: 'gpt-4o',
        temperature: 0.2,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userContent }
        ]
      });
      const durationMs = Date.now() - started;
      const raw = response.choices?.[0]?.message?.content || '';
      
      this._log('generatePlan.rawResponse', { 
        durationMs, 
        rawLength: raw.length,
        fullRawResponse: raw
      });
      
      this._log('generatePlan.fullRawContent', raw);
      
      const parsed = await this.parseJsonFromText(raw);
      if (!parsed) {
        this._log('generatePlan.parseFailed', { 
          rawLength: raw.length,
          rawPreview: raw.slice(0, 1000),
          parseAttempts: tryAllParseAttempts(raw)
        });
        throw new Error(`AI did not return a valid plan. Raw response length: ${raw.length}, Preview: ${raw.slice(0, 200)}...`);
      }
      const normalised = normalisePlan(parsed);
      try { (normalised as any).__raw = raw; } catch {}
      this._log('generatePlan.success', { steps: normalised.steps?.length || 0 });
      return normalised;
    } catch (error: any) {
      this._log('generatePlan.error', { durationMs: Date.now() - started, error: String(error?.message || error) });
      throw error;
    }
  }

  /**
   * Generate proactive code insights from code-only context.
   * Returns a normalized payload with { title, summary, insights: [{id,severity,message,hint,file,line,range,codeSample}], __raw }
   */
  async generateProactiveInsights(proactiveContext: any) {
    const PROACTIVE_SYSTEM_PROMPT = `You are reAlize, an AI that proactively reviews code in VS Code.
Respond only with JSON matching this schema:
{
  "title": string,
  "summary": string,
  "insights": [
    {
      "id": string,
      "severity": "info" | "warning" | "error",
      "message": string,
      "hint"?: string,
      "file"?: string,
      "line"?: number,
      "range"?: { "startLine": number, "startColumn": number, "endLine": number, "endColumn": number },
      "codeSample"?: string
    }
  ]
}
Focus on likely user intent and preemptive mistakes. Examples: off-by-one in loops, null checks, misuse of APIs, inefficient patterns. Keep it concise and high signal.`;

    const started = Date.now();
    this._log('proactive.start', { openEditors: proactiveContext?.openEditors?.length || 0 });
    try {
      const response = await this.client.chat.completions.create({
        model: 'gpt-4o',
        temperature: 0.1,
        messages: [
          { role: 'system', content: PROACTIVE_SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify(proactiveContext, null, 2) }
        ]
      });
      const raw = response.choices?.[0]?.message?.content || '';
      this._log('proactive.rawResponse', { durationMs: Date.now() - started, rawLength: raw.length, fullRawResponse: raw });
      const parsed = await this.parseJsonFromText(raw);
      if (!parsed) throw new Error('AI did not return valid proactive insights JSON');
      const normalized = normalizeProactive(parsed);
      try { (normalized as any).__raw = raw; } catch {}
      return normalized;
    } catch (error: any) {
      this._log('proactive.error', { durationMs: Date.now() - started, error: String(error?.message || error) });
      // Fallback: minimal insight
      return {
        title: 'Proactive Review',
        summary: 'Automatic insight generation failed. No actionable items produced.',
        insights: []
      };
    }
  }
}

function tryAllParseAttempts(text: string) {
  const attempts = [];
  
  // Attempt 1: Direct parse
  try {
    JSON.parse(text.trim());
    attempts.push({ method: 'direct', success: true });
  } catch (e: any) {
    attempts.push({ method: 'direct', success: false, error: e.message });
  }
  
  // Attempt 2: Code fence extraction
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try {
      JSON.parse(fence[1].trim());
      attempts.push({ method: 'fence', success: true });
    } catch (e: any) {
      attempts.push({ method: 'fence', success: false, error: e.message });
    }
  }
  
  // Attempt 3: Brace matching
  const braceMatch = text.match(/\{[\s\S]*\}/);
  if (braceMatch) {
    try {
      JSON.parse(braceMatch[0]);
      attempts.push({ method: 'brace', success: true });
    } catch (e: any) {
      attempts.push({ method: 'brace', success: false, error: e.message });
    }
  }
  
  // Attempt 4: Find first { to last }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    try {
      const extracted = text.slice(firstBrace, lastBrace + 1);
      JSON.parse(extracted);
      attempts.push({ method: 'firstToLast', success: true });
    } catch (e: any) {
      attempts.push({ method: 'firstToLast', success: false, error: e.message });
    }
  }
  
  return attempts;
}

function attemptJsonRepair(jsonStr: string) {
  try {
    // Common fixes for malformed JSON
    let fixed = jsonStr;
    
    // Fix unescaped quotes in strings
    fixed = fixed.replace(/(?<!\\)"/g, '\\"');
    
    // Remove trailing commas
    fixed = fixed.replace(/,(\s*[}\]])/g, '$1');
    
    // Add missing closing brackets/braces if the JSON seems incomplete
    const openBraces = (fixed.match(/\{/g) || []).length;
    const closeBraces = (fixed.match(/\}/g) || []).length;
    const openBrackets = (fixed.match(/\[/g) || []).length;
    const closeBrackets = (fixed.match(/\]/g) || []).length;
    
    // Add missing closing braces
    for (let i = 0; i < openBraces - closeBraces; i++) {
      fixed += '}';
    }
    
    // Add missing closing brackets
    for (let i = 0; i < openBrackets - closeBrackets; i++) {
      fixed += ']';
    }
    
    return JSON.parse(fixed);
  } catch {
    return null;
  }
}

function normalisePlan(plan: any) {
  const safePlan: any = {
    title: typeof plan.title === 'string' && plan.title.trim() ? plan.title.trim() : 'AI Debug Plan',
    summary: typeof plan.summary === 'string' ? plan.summary.trim() : '',
    explanation: typeof plan.explanation === 'string' ? plan.explanation.trim() : '',
    steps: []
  };
  if (Array.isArray(plan.steps)) {
    let counter = 1;
    for (const step of plan.steps) {
      if (!step || typeof step !== 'object') continue;
      const id = typeof step.id === 'string' && step.id ? step.id : `step-${counter++}`;
      const label = typeof step.label === 'string' && step.label ? step.label : id;
      const detail = typeof step.detail === 'string' ? step.detail : '';
      const action = normaliseAction(step.action);
      if (!action) continue;
      safePlan.steps.push({ id, label, detail, action });
    }
  }
  if (safePlan.steps.length === 0) {
    safePlan.steps.push({ id: 'step-1', label: 'Review debugger state manually', detail: '', action: { type: 'comment', message: 'No actionable steps generated.' } });
  }

  // Ensure summary and explanation are not empty so the assistant can display meaningful text
  if (!safePlan.summary || !safePlan.summary.trim()) {
    const count = safePlan.steps.length;
    const first = safePlan.steps[0]?.label || 'Inspect recent changes and debugger state';
    safePlan.summary = `Summary: Plan prepared with ${count} step${count === 1 ? '' : 's'}. First action: ${first}.`;
  }
  if (!safePlan.explanation || !safePlan.explanation.trim()) {
    const count = safePlan.steps.length;
    const stepPreview = safePlan.steps.slice(0, 3).map((s: any) => `- ${s.label}`).join('\n');
    safePlan.explanation = `Issue Diagnosis: Analysis completed with ${count} step${count === 1 ? '' : 's'} identified.\n\nResolution Strategy: Execute the proposed plan to address the issue.\n\nInitial Steps:\n${stepPreview}`;
  }
  return safePlan;
}

function normaliseAction(action: any) {
  if (!action || typeof action !== 'object') return null;
  const type = typeof action.type === 'string' ? action.type : 'comment';
  switch (type) {
    case 'comment':
      return { type: 'comment', message: typeof action.message === 'string' ? action.message : '' };
    case 'command':
      if (typeof action.command !== 'string') return null;
      return { type: 'command', command: action.command, arguments: Array.isArray(action.arguments) ? action.arguments : [] };
    case 'start':
      return { type: 'start' };
    case 'setBreakpoint':
    case 'removeBreakpoint':
      return {
        type,
        file: typeof action.file === 'string' ? action.file : '',
        line: isFiniteNumber(action.line) ? action.line : undefined,
        column: isFiniteNumber(action.column) ? action.column : undefined,
        condition: typeof action.condition === 'string' ? action.condition : undefined,
        hitCondition: typeof action.hitCondition === 'string' ? action.hitCondition : undefined,
        logMessage: typeof action.logMessage === 'string' ? action.logMessage : undefined,
        enabled: typeof action.enabled === 'boolean' ? action.enabled : undefined
      };
    case 'editFile':
      return {
        type,
        file: typeof action.file === 'string' ? action.file : '',
        rationale: typeof action.rationale === 'string' ? action.rationale : undefined,
        preview: typeof action.preview === 'string' ? action.preview : undefined,
        proposedText: typeof action.proposedText === 'string' ? action.proposedText : undefined,
        changes: Array.isArray(action.changes) ? action.changes.map(mapChange).filter(Boolean) : []
      };
    case 'sequence': {
      const steps = Array.isArray(action.steps) ? action.steps.filter(s => s && typeof s === 'object') : [];
      // Shallow-normalize known fields of nested steps; keep as-is so executor can process
      return {
        type: 'sequence',
        steps
      };
    }
    case 'pause':
    case 'continue':
    case 'stepOver':
    case 'stepInto':
    case 'stepOut':
    case 'restart':
    case 'stop':
      return { type };
    default:
      return null;
  }
}

function mapChange(change: any) {
  if (!change || typeof change !== 'object') return null;
  const newText = typeof change.newText === 'string' ? change.newText : typeof change.text === 'string' ? change.text : '';
  const range = change.range && typeof change.range === 'object' ? {
    startLine: isFiniteNumber(change.range.startLine) ? change.range.startLine : undefined,
    startColumn: isFiniteNumber(change.range.startColumn) ? change.range.startColumn : undefined,
    endLine: isFiniteNumber(change.range.endLine) ? change.range.endLine : undefined,
    endColumn: isFiniteNumber(change.range.endColumn) ? change.range.endColumn : undefined
  } : undefined;
  return { range, newText };
}

function isFiniteNumber(value: any) {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeProactive(data: any) {
  const title = typeof data?.title === 'string' && data.title.trim() ? data.title.trim() : 'Proactive Review';
  const summary = typeof data?.summary === 'string' ? data.summary.trim() : '';
  const items = Array.isArray(data?.insights) ? data.insights : [];
  const insights = [];
  let idx = 1;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    insights.push({
      id: typeof item.id === 'string' && item.id ? item.id : `insight-${idx++}`,
      severity: ['info','warning','error'].includes(item.severity) ? item.severity : 'warning',
      message: String(item.message || '').trim(),
      hint: typeof item.hint === 'string' ? item.hint : undefined,
      file: typeof item.file === 'string' ? item.file : undefined,
      line: Number.isFinite(item.line) ? item.line : undefined,
      range: item.range && typeof item.range === 'object' ? {
        startLine: Number.isFinite(item.range.startLine) ? item.range.startLine : undefined,
        startColumn: Number.isFinite(item.range.startColumn) ? item.range.startColumn : undefined,
        endLine: Number.isFinite(item.range.endLine) ? item.range.endLine : undefined,
        endColumn: Number.isFinite(item.range.endColumn) ? item.range.endColumn : undefined
      } : undefined,
      codeSample: typeof item.codeSample === 'string' ? item.codeSample : undefined
    });
  }
  return { title, summary, insights };
}
