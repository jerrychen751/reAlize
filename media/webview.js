/* global acquireVsCodeApi */
// @ts-ignore - provided by VS Code webview runtime
const vscode = acquireVsCodeApi();

// Chat elements
/** @type {HTMLDivElement | null} */
const chatLog = /** @type {any} */ (document.getElementById('chat-log'));
/** @type {HTMLInputElement | null} */
const chatInput = /** @type {any} */ (document.getElementById('chat-input'));
/** @type {HTMLButtonElement | null} */
const chatSendButton = /** @type {any} */ (document.getElementById('chat-send'));
const planStatus = document.getElementById('plan-status');
let currentPlanStepsContainer = null; // <ol> inside last AI plan bubble
let suppressPlanRender = false;
//

// Other panels
const contextData = document.getElementById('context-data');
const chatPanel = document.getElementById('chat-panel');
const contextPanel = document.getElementById('context-panel');
const variablesContainer = document.getElementById('variables-container');
const callStackContainer = document.getElementById('callstack-container');

function getPlanContainer() {
    if (!contextPanel) return null;
    let container = contextPanel.querySelector('#plan-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'plan-container';
        contextPanel.appendChild(container);
    }
    return container;
}

// no-op placeholders to avoid unused warnings removed

function cancelCurrentPlanRender() {
    suppressPlanRender = true;
    try { setPlanStatus(''); } catch {}
    try { chatPanel?.classList.remove('ai-thinking'); contextPanel?.classList.remove('ai-thinking'); } catch {}
    try { const container = getPlanContainer(); if (container) container.innerHTML = ''; } catch {}
}

// Build a nicer, structured chat bubble for the explanation
function createExplanationBubble(text) {
    const container = document.createElement('div');
    container.className = 'explanation-bubble';
    const title = document.createElement('div');
    title.className = 'section-title';
    title.textContent = 'Explanation';
    container.appendChild(title);
    // Try to split into sections based on known labels
    const diagMatch = text.match(/(?:^|\n)\s*Issue\s*Diagnosis\s*:([^]*?)(?=\n\s*Resolution\s*Strategy\s*:|$)/i);
    const stratMatch = text.match(/(?:^|\n)\s*Resolution\s*Strategy\s*:([^]*$)/i);
    const diagText = diagMatch ? diagMatch[1].trim() : '';
    const stratText = stratMatch ? stratMatch[1].trim() : '';
    if (diagText) {
        const h = document.createElement('div');
        h.className = 'section-subtitle';
        h.textContent = 'Issue Diagnosis';
        const p = document.createElement('div');
        p.className = 'section-body';
        p.appendChild(renderRichText(diagText));
        container.appendChild(h);
        container.appendChild(p);
    }
    if (stratText) {
        const h = document.createElement('div');
        h.className = 'section-subtitle';
        h.textContent = 'Resolution Strategy';
        const p = document.createElement('div');
        p.className = 'section-body';
        p.appendChild(renderRichText(stratText));
        container.appendChild(h);
        container.appendChild(p);
    }
    if (!diagText && !stratText) {
        const p = document.createElement('div');
        p.className = 'section-body';
        p.appendChild(renderRichText(text));
        container.appendChild(p);
    }
    return container;
}

function sendMessage(message) {
    console.log('[reAlize:webview] sendMessage', message);
    vscode.postMessage(message);
}

// Explanation formatting helpers (handles string or object)
function formatExplanation(expl) {
    try {
        if (typeof expl === 'string') {
            const t = expl.trim();
            if (t) return t;
        }
        if (expl && typeof expl === 'object') {
            const diag = expl['Issue Diagnosis'] || expl['issue diagnosis'] || expl['diagnosis'] || expl.diagnosis;
            const strat = expl['Resolution Strategy'] || expl['resolution strategy'] || expl['strategy'] || expl.strategy;
            const parts = [];
            if (typeof diag === 'string' && diag.trim()) parts.push(`Issue Diagnosis: ${diag.trim()}`);
            if (typeof strat === 'string' && strat.trim()) parts.push(`Resolution Strategy: ${strat.trim()}`);
            if (parts.length) return parts.join('\n\n');
            try { return JSON.stringify(expl, null, 2); } catch {}
            return String(expl);
        }
    } catch {}
    return '';
}

function extractExplanationFromMessage(msg) {
    try {
        const plan = msg?.plan || {};
        const direct = formatExplanation(plan.explanation);
        if (direct && direct.trim()) return direct.trim();
        const raw = msg?.raw;
        if (raw && typeof raw === 'string') {
            try {
                const parsed = JSON.parse(raw);
                const fromRaw = formatExplanation(parsed?.explanation);
                if (fromRaw && fromRaw.trim()) return fromRaw.trim();
            } catch {}
        }
    } catch {}
    return '';
}

// --- Rich text rendering (inline/fenced code)
function renderRichText(input) {
    const fragment = document.createDocumentFragment();
    const text = typeof input === 'string' ? input : String(input ?? '');
    if (!text) return fragment;

    const fenceRegex = /```([\w+-]*)\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let match;
    while ((match = fenceRegex.exec(text)) !== null) {
        const before = text.slice(lastIndex, match.index);
        if (before) fragment.appendChild(inlineWithCode(before));
        const lang = (match[1] || '').toLowerCase();
        const codeText = match[2] || '';
        const pre = document.createElement('pre');
        pre.className = 'code-block';
        const codeEl = document.createElement('code');
        if (lang) codeEl.setAttribute('data-lang', lang);
        codeEl.textContent = codeText.replace(/\n+$/, '');
        pre.appendChild(codeEl);
        fragment.appendChild(pre);
        lastIndex = fenceRegex.lastIndex;
    }
    const tail = text.slice(lastIndex);
    if (tail) fragment.appendChild(inlineWithCode(tail));
    return fragment;
}

function inlineWithCode(text) {
    const frag = document.createDocumentFragment();
    const inlineRegex = /`([^`]+)`/g;
    let last = 0;
    let m;
    while ((m = inlineRegex.exec(text)) !== null) {
        const preText = text.slice(last, m.index);
        if (preText) frag.appendChild(document.createTextNode(preText));
        const code = document.createElement('code');
        code.className = 'inline-code';
        code.textContent = m[1];
        frag.appendChild(code);
        last = inlineRegex.lastIndex;
    }
    const rest = text.slice(last);
    if (rest) frag.appendChild(document.createTextNode(rest));
    return frag;
}

function CALL_CONTINUE() { sendMessage({ command: 'workbench.action.debug.continue' }); }
function CALL_STEP_OVER() { sendMessage({ command: 'workbench.action.debug.stepOver' }); }
function CALL_STEP_INTO() { sendMessage({ command: 'workbench.action.debug.stepInto' }); }
function CALL_STEP_OUT() { sendMessage({ command: 'workbench.action.debug.stepOut' }); }
function CALL_RESTART() { sendMessage({ command: 'workbench.action.debug.restart' }); }
function CALL_STOP() { sendMessage({ command: 'workbench.action.debug.stop' }); }
function CALL_REFRESH_CONTEXT() { sendMessage({ request: 'refreshContext', prompt: chatInput?.value || '' }); }
function CALL_PROACTIVE_TOGGLE(enabled) { 
    if (enabled) {
        // Show warning message in chat when enabling proactive mode
        const warningContainer = document.createElement('div');
        warningContainer.className = 'chat-bubble warning-bubble';
        
        const header = document.createElement('div');
        header.className = 'warning-header';
        const icon = document.createElement('i');
        icon.className = 'codicon codicon-warning';
        const headerText = document.createElement('span');
        headerText.textContent = 'Proactive Mode Enabled';
        header.appendChild(icon);
        header.appendChild(headerText);
        warningContainer.appendChild(header);
        
        const message = document.createElement('div');
        message.className = 'warning-message';
        message.innerHTML = `
            <p><strong>Proactive Mode is now active.</strong></p>
            <p>This will:</p>
            <ul>
                <li>Automatically provide code context to reAlize.</li>
                <li>Use your reAlize quota.</li>
                <li>Generate suggestions in the background at smart intervals.</li>
            </ul>
            <p>You can disable it anytime using the toggle in the toolbar.</p>
        `;
        warningContainer.appendChild(message);
        
        appendChatMessage('ai', warningContainer);
    }
    sendMessage({ request: 'toggleProactive', enabled }); 
}

window.CALL_CONTINUE = CALL_CONTINUE;
window.CALL_STEP_OVER = CALL_STEP_OVER;
window.CALL_STEP_INTO = CALL_STEP_INTO;
window.CALL_STEP_OUT = CALL_STEP_OUT;
window.CALL_RESTART = CALL_RESTART;
window.CALL_STOP = CALL_STOP;
window.CALL_REFRESH_CONTEXT = CALL_REFRESH_CONTEXT;
window.CALL_PROACTIVE_TOGGLE = CALL_PROACTIVE_TOGGLE;

// Chat send handlers
if (chatSendButton) {
    chatSendButton.addEventListener('click', () => {
        const prompt = chatInput?.value?.trim();
        if (!prompt) {
            setPlanStatus('Describe what you need help with first.');
            return;
        }
        suppressPlanRender = false;
        appendChatMessage('user', prompt);
        chatInput.value = '';
        setPlanStatus('Generating plan…', 'loading');
        sendMessage({ request: 'startPlan', prompt });
    });
}
if (chatInput) {
    chatInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey) {
            ev.preventDefault();
            chatSendButton?.click();
        }
    });
}

function setPlanStatus(text, type = 'info') {
    if (!planStatus) return;
    planStatus.dataset.state = type;
    // Character wave rendering when loading
    if (type === 'loading') {
        try {
            planStatus.innerHTML = '';
            const delayStepSeconds = 0.08;
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                const span = document.createElement('span');
                span.className = 'wave-char';
                span.style.animationDelay = `${(i * delayStepSeconds).toFixed(2)}s`;
                span.textContent = ch === ' ' ? '\u00A0' : ch;
                planStatus.appendChild(span);
            }
            // Add cancel button to allow suppressing the upcoming render
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'status-cancel';
            cancelBtn.title = 'Cancel';
            cancelBtn.setAttribute('aria-label', 'Cancel');
            const cancelIcon = document.createElement('i');
            cancelIcon.className = 'codicon codicon-close';
            cancelBtn.appendChild(cancelIcon);
            cancelBtn.addEventListener('click', () => { cancelCurrentPlanRender(); });
            planStatus.appendChild(cancelBtn);
            return;
        } catch {}
    }
    // Fallback / non-loading: plain text
    planStatus.textContent = text;
}

function renderPlan(plan) {
    const bubble = document.createElement('div');
    bubble.className = 'chat-bubble';

    const title = document.createElement('h3');
    title.textContent = plan?.title || 'Proposed Plan';
    bubble.appendChild(title);

    if (plan?.summary) {
        const summary = document.createElement('div');
        summary.className = 'summary';
        summary.appendChild(renderRichText(plan.summary));
        bubble.appendChild(summary);
    }

    const stepsList = document.createElement('ol');
    stepsList.className = 'steps';
    currentPlanStepsContainer = stepsList;

    if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'empty-state';
        empty.textContent = 'No plan generated yet.';
        stepsList.appendChild(empty);
    } else {
        // Consolidate contiguous chains of set/remove breakpoint steps into single cards
        const groups = [];
        let i = 0;
        while (i < plan.steps.length) {
            const step = plan.steps[i];
            const t = step?.action?.type;
            if (t === 'setBreakpoint' || t === 'removeBreakpoint') {
                const groupType = t;
                const group = [];
                while (i < plan.steps.length && plan.steps[i]?.action?.type === groupType) {
                    group.push(plan.steps[i]);
                    i++;
                }
                groups.push({ kind: groupType, steps: group });
            } else {
                groups.push({ kind: 'other', steps: [step] });
                i++;
            }
        }

        for (const g of groups) {
            if (g.kind === 'setBreakpoint' || g.kind === 'removeBreakpoint') {
                const isSet = g.kind === 'setBreakpoint';
                const li = document.createElement('li');
                li.className = 'step-item';
                const header = document.createElement('div');
                header.className = 'step-header';
                const title2 = document.createElement('div');
                title2.className = 'step-title';
                title2.textContent = isSet ? 'Apply all suggested breakpoints' : 'Remove all selected breakpoints';
                const status2 = document.createElement('div');
                status2.className = 'step-status pending';
                status2.dataset.status = 'pending';
                const icon2 = document.createElement('i');
                icon2.className = 'codicon codicon-circle-outline';
                status2.appendChild(icon2);
                header.appendChild(title2);
                header.appendChild(status2);
                li.appendChild(header);

                const actions = document.createElement('div');
                actions.className = 'step-actions';
                const execAll = document.createElement('button');
                execAll.textContent = isSet ? 'Execute All' : 'Remove All';
                execAll.addEventListener('click', () => {
                    execAll.textContent = 'Executed';
                    execAll.disabled = true;
                    for (const s of g.steps) {
                        sendMessage({ request: 'executeStep', stepId: s.id });
                    }
                    status2.dataset.status = 'success';
                    status2.className = 'step-status success';
                    icon2.className = 'codicon codicon-pass';
                });
                actions.appendChild(execAll);
                li.appendChild(actions);
                stepsList.appendChild(li);
            } else {
                // Render regular step(s)
                for (const s of g.steps) {
                    stepsList.appendChild(renderStep(s));
                }
            }
        }
    }
    bubble.appendChild(stepsList);

    const container = getPlanContainer();
    if (container) {
        container.innerHTML = '';
        container.appendChild(bubble);
    } else {
        // Fallback: if context panel not available, append to chat
        appendChatMessage('ai', bubble);
    }
}

// removed: renderBreakpointsPanel

function renderTimelineChip(event) {
    const { kind, when, details } = event || {};
    const container = getPlanContainer();
    if (!container) return;
    const chip = document.createElement('div');
    chip.className = 'timeline-chip';
    const icon = document.createElement('i');
    icon.className = kind === 'breakpoint-hit' ? 'codicon codicon-debug-breakpoint' : 'codicon codicon-clock';
    const text = document.createElement('span');
    const ts = when ? new Date(when).toLocaleTimeString() : '';
    const frame = Array.isArray(details?.callStack) && details.callStack[0] ? details.callStack[0] : null;
    const loc = frame && frame.source && frame.source.name ? `${frame.source.name}:${frame.line}` : '';
    text.textContent = kind === 'breakpoint-hit' ? `Breakpoint hit ${loc ? 'at ' + loc : ''} (${ts})` : `${kind} (${ts})`;
    chip.appendChild(icon);
    chip.appendChild(text);
    container.appendChild(chip);
}

function safeRenderPlan(plan) {
    if (suppressPlanRender) return;
    try {
        renderPlan(plan);
    } catch (err) {
        console.error('[reAlize:webview] renderPlan error', err);
        try { appendChatMessage('ai', 'Plan received but failed to render. See console for details.'); } catch {}
        try { appendChatMessage('ai', JSON.stringify(plan, null, 2)); } catch {}
    }
}

function renderStep(step) {
    console.log('[reAlize:webview] renderStep', { stepId: step?.id, status: step?.status, actionType: step?.action?.type });
    const li = document.createElement('li');
    li.className = 'step-item';
    li.dataset.stepId = step.id;

    const header = document.createElement('div');
    header.className = 'step-header';

    const title = document.createElement('div');
    title.className = 'step-title';
    title.textContent = step.label || step.title || step.name || step.summary || step.description || step.id;

    const status = document.createElement('div');
    status.className = `step-status ${step.status || 'pending'}`;
    status.dataset.status = step.status || 'pending';
    // Icon-only badge using codicons
    const icon = document.createElement('i');
    icon.className = getStatusIconClass(step.status || 'pending');
    status.appendChild(icon);

    header.appendChild(title);
    header.appendChild(status);
    li.appendChild(header);

    if (step.detail) {
        const detail = document.createElement('div');
        detail.className = 'step-detail';
        detail.appendChild(renderRichText(step.detail));
        li.appendChild(detail);
    }

    if (step.action && step.action.type === 'comment' && step.action.message && !step.detail) {
        const comment = document.createElement('div');
        comment.className = 'step-detail';
        comment.appendChild(renderRichText(step.action.message));
        li.appendChild(comment);
    }

    if (step.action && step.action.type !== 'comment') {
        const actions = document.createElement('div');
        actions.className = 'step-actions';
        const runButton = document.createElement('button');
        runButton.textContent = 'Execute';
        runButton.addEventListener('click', () => {
            sendMessage({ request: 'executeStep', stepId: step.id });
        });
        actions.appendChild(runButton);
        li.appendChild(actions);
    }

    return li;
}

function updateStepStatus(stepId, status, detail) {
    console.log('[reAlize:webview] updateStepStatus', { stepId, status, hasDetail: !!detail });
    const container = currentPlanStepsContainer || document;
    const li = container?.querySelector(`li[data-step-id="${stepId}"]`);
    if (!li) return;
    const statusEl = li.querySelector('.step-status');
    if (statusEl) {
        statusEl.dataset.status = status;
        statusEl.className = `step-status ${status}`;
        // Replace icon
        statusEl.innerHTML = '';
        const icon = document.createElement('i');
        icon.className = getStatusIconClass(status);
        statusEl.appendChild(icon);
    }
    if (detail) {
        let detailEl = li.querySelector('.step-detail');
        if (!detailEl) {
            detailEl = document.createElement('div');
            detailEl.className = 'step-detail';
            li.appendChild(detailEl);
        }
        detailEl.textContent = detail;
    }
}

// Map status to codicon classes
function getStatusIconClass(status) {
    switch ((status || '').toLowerCase()) {
        case 'success':
            return 'codicon codicon-pass'; // green via CSS
        case 'failed':
            return 'codicon codicon-error'; // red via CSS
        case 'running':
            return 'codicon codicon-sync';
        case 'cancelled':
            return 'codicon codicon-circle-slash';
        case 'pending':
        default:
            return 'codicon codicon-circle-outline'; // hollow gray circle
    }
}

function updateContext(context) {
    console.log('[reAlize:webview] updateContext', { hasContext: !!context });
    if (!contextData) return;
    // Do not show raw JSON in the UI anymore; keep area empty
    contextData.textContent = '';
}

function clearVariables() {
    if (variablesContainer) variablesContainer.innerHTML = '';
}

function clearCallStack() {
    if (callStackContainer) callStackContainer.innerHTML = '';
}

function updateVariables(scopes) {
    console.log('[reAlize:webview] updateVariables', { scopes: Array.isArray(scopes) ? scopes.length : 0 });
    if (!variablesContainer) return;
    variablesContainer.innerHTML = '';
    if (!Array.isArray(scopes) || scopes.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No variables available.';
        variablesContainer.appendChild(empty);
        return;
    }
    for (const scope of scopes) {
        const scopeElement = document.createElement('div');
        scopeElement.className = 'scope';

        const scopeName = document.createElement('div');
        scopeName.className = 'scope-name';
        scopeName.textContent = scope.scope || scope.frame || 'Scope';
        scopeElement.appendChild(scopeName);

        const variablesList = document.createElement('ul');
        variablesList.className = 'variables-list';
        for (const variable of scope.variables || []) {
            const variableItem = document.createElement('li');
            variableItem.className = 'variable-item';
            const name = document.createElement('span');
            name.className = 'variable-name';
            name.textContent = `${variable.name}`;
            const value = document.createElement('span');
            value.className = 'variable-value';
            value.textContent = ` ${variable.value}`;
            variableItem.appendChild(name);
            variableItem.appendChild(value);
            variablesList.appendChild(variableItem);
        }
        scopeElement.appendChild(variablesList);
        variablesContainer.appendChild(scopeElement);
    }
}

function updateCallStack(callStack) {
    console.log('[reAlize:webview] updateCallStack', { frames: Array.isArray(callStack) ? callStack.length : 0 });
    if (!callStackContainer) return;
    callStackContainer.innerHTML = '';
    if (!Array.isArray(callStack) || callStack.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No call stack available.';
        callStackContainer.appendChild(empty);
        return;
    }
    const list = document.createElement('ul');
    list.className = 'callstack-list';
    for (const frame of callStack) {
        const frameItem = document.createElement('li');
        frameItem.className = 'callstack-item';
        const name = document.createElement('span');
        name.className = 'frame-name';
        name.textContent = frame.name || 'frame';
        frameItem.appendChild(name);
        if (frame.source) {
            const source = document.createElement('span');
            source.className = 'frame-source';
            const sourceName = frame.source.name || frame.source.path || '';
            const location = frame.line ? `${sourceName}:${frame.line}` : sourceName;
            source.textContent = location;
            frameItem.appendChild(source);
        }
        list.appendChild(frameItem);
    }
    callStackContainer.appendChild(list);
}

window.addEventListener('message', event => {
    console.log('[reAlize:webview] message ky');
    const message = event.data;
    const type = message?.type || message?.command;
    
    const summary = {
        type,
        command: message?.command,
        request: message?.request,
        hasPlan: !!message?.plan,
        hasContext: !!message?.context
    };
    void summary; // keep shape for future debugging without linter noise
    // Fast-path safeguard: if a plan object is present, render it regardless of type matching
    try {
        if (message && message.plan && Array.isArray(message.plan.steps)) {
            if (suppressPlanRender) {
                setPlanStatus('');
                chatPanel?.classList.remove('ai-thinking');
                contextPanel?.classList.remove('ai-thinking');
                return;
            }
            setPlanStatus('Plan ready.');
            safeRenderPlan(message.plan);
            if (message.context) updateContext(message.context);
            chatPanel?.classList.remove('ai-thinking');
            contextPanel?.classList.remove('ai-thinking');
            // Post explanation to Assistant chat (fast-path)
            try {
                const explanationText = extractExplanationFromMessage(message);
                if (explanationText) {
                    appendChatMessage('ai', createExplanationBubble(explanationText));
                } else {
                    const title = message?.plan?.title || 'Plan';
                    const stepsCount = Array.isArray(message?.plan?.steps) ? message.plan.steps.length : 0;
                    appendChatMessage('ai', `Explanation not provided by the model. ${title} includes ${stepsCount} step${stepsCount === 1 ? '' : 's'}.`);
                }
            } catch {}
            return;
        }
    } catch {}
    try {
    switch (type) {
        case 'ping':
            break;
        case 'updateButtons':
            updateButtonState(message.isDebugging);
            break;
        case 'updateDebugInfo':
            updateVariables(message.variables);
            updateCallStack(message.callStack);
            break;
        case 'updateBreakpoints':
            // No longer render a breakpoints list in the UI
            break;
        case 'updateConsole':
            console.log('[reAlize] Console output:', message.lines);
            break;
        case 'planLoading':
            if (suppressPlanRender) {
                setPlanStatus('');
                chatPanel?.classList.remove('ai-thinking');
                contextPanel?.classList.remove('ai-thinking');
                break;
            }
            setPlanStatus('Generating plan…', 'loading');
            chatPanel?.classList.add('ai-thinking');
            contextPanel?.classList.add('ai-thinking');
            break;
        case 'planReady':
            if (suppressPlanRender) {
                setPlanStatus('');
                chatPanel?.classList.remove('ai-thinking');
                contextPanel?.classList.remove('ai-thinking');
                break;
            }
            setPlanStatus('Plan ready.');
            safeRenderPlan(message.plan);
            if (message.context) updateContext(message.context);
            chatPanel?.classList.remove('ai-thinking');
            contextPanel?.classList.remove('ai-thinking');

            // Post explanation to Assistant chat (standard path)
            try {
                const explanationText = extractExplanationFromMessage(message);
                if (explanationText) {
                    appendChatMessage('ai', createExplanationBubble(explanationText));
                } else {
                    const title = message?.plan?.title || 'Plan';
                    const stepsCount = Array.isArray(message?.plan?.steps) ? message.plan.steps.length : 0;
                    appendChatMessage('ai', `Explanation not provided by the model. ${title} includes ${stepsCount} step${stepsCount === 1 ? '' : 's'}.`);
                }
            } catch {}
            break;
        case 'planError':
            setPlanStatus(`⚠️ ${message.message}`, 'error');
            appendChatMessage('ai', `⚠️ ${message.message}`);
            chatPanel?.classList.remove('ai-thinking');
            contextPanel?.classList.remove('ai-thinking');
            break;
        case 'planStepUpdate':
            if (suppressPlanRender) { break; }
            updateStepStatus(message.stepId, message.status, message.detail);
    try {
        const anyRunning = document.querySelector('.step-status.running');
        if (anyRunning) {
            chatPanel?.classList.add('ai-thinking');
            contextPanel?.classList.add('ai-thinking');
        } else {
            chatPanel?.classList.remove('ai-thinking');
            contextPanel?.classList.remove('ai-thinking');
        }
    } catch {}
            break;
        case 'contextSnapshot':
            updateContext(message.context);
            break;
        case 'breakpointPrompt':
            try {
                const isAuto = !!message.autoFollowEnabled;
                const container = document.createElement('div');
                container.className = 'chat-bubble breakpoint-bubble';
                const header = document.createElement('div');
                header.className = 'bp-header';
                const icon = document.createElement('i');
                icon.className = 'codicon codicon-debug-breakpoint';
                const title = document.createElement('span');
                title.textContent = 'Breakpoint hit';
                header.appendChild(icon);
                header.appendChild(title);
                container.appendChild(header);

                const desc = document.createElement('div');
                desc.className = 'bp-desc';
                desc.textContent = isAuto
                    ? 'Captured runtime context. reAlize is preparing a follow-up plan.'
                    : 'Captured runtime context. You can ask reAlize to propose the next steps.';
                container.appendChild(desc);

                const actions = document.createElement('div');
                actions.className = 'bp-actions';
                const askBtn = document.createElement('button');
                askBtn.className = 'primary';
                askBtn.textContent = isAuto ? 'Re-generate with this context' : 'Ask reAlize for a plan';
                askBtn.addEventListener('click', () => {
                    const prompt = chatInput?.value?.trim() || 'Follow-up after breakpoint hit';
                    sendMessage({ request: 'followupPlan', prompt });
                });
                const continueBtn = document.createElement('button');
                continueBtn.textContent = 'Continue';
                continueBtn.addEventListener('click', () => CALL_CONTINUE());
                const stepOverBtn = document.createElement('button');
                stepOverBtn.textContent = 'Step Over';
                stepOverBtn.addEventListener('click', () => CALL_STEP_OVER());
                const stepIntoBtn = document.createElement('button');
                stepIntoBtn.textContent = 'Step Into';
                stepIntoBtn.addEventListener('click', () => CALL_STEP_INTO());
                const stepOutBtn = document.createElement('button');
                stepOutBtn.textContent = 'Step Out';
                stepOutBtn.addEventListener('click', () => CALL_STEP_OUT());
                actions.appendChild(askBtn);
                actions.appendChild(continueBtn);
                actions.appendChild(stepOverBtn);
                actions.appendChild(stepIntoBtn);
                actions.appendChild(stepOutBtn);
                container.appendChild(actions);

                appendChatMessage('ai', container);
            } catch {}
            break;
        case 'timelineEvent':
            try { renderTimelineChip(message); } catch (e) { console.error('[reAlize:webview] timeline render error', e); }
            break;
        case 'batchApplyResult':
            try { appendChatMessage('ai', `Applied ${message.applied||0} breakpoint(s).${message.error ? ' Error: ' + message.error : ''}`); } catch {}
            break;
        case 'proactiveInsights':
            try { renderProactiveInsights(message); } catch (e) { console.error('[reAlize:webview] proactive render error', e); }
            break;
        case 'proactiveState':
            try { updateProactiveToggle(message.enabled); } catch (e) { console.error('[reAlize:webview] proactive state error', e); }
            break;
        default:
            console.warn('[reAlize] Unknown message', message);
            break;
    }
    } catch (e) {
        console.error('[reAlize:webview] message dispatch error', e);
    }
});

function updateButtonState(isDebugging) {
    const ids = ['continue', 'step-over', 'step-into', 'step-out', 'restart', 'stop'];
    for (const id of ids) {
        const btn = document.getElementById(id);
        if (btn instanceof HTMLButtonElement) btn.disabled = !isDebugging;
    }
    if (!isDebugging) {
        clearVariables();
        clearCallStack();
    }
}

sendMessage({ request: 'ready' });
sendMessage({ request: 'breakpoints' });
sendMessage({ request: 'console' });
sendMessage({ request: 'getProactiveState' });

// --- Chat helpers
function appendChatMessage(role, content) {
    if (!chatLog) return;
    const item = document.createElement('div');
    item.className = `chat-message ${role}`;


    const bubble = typeof content === 'string'
        ? (() => { const b = document.createElement('div'); b.className = 'chat-bubble'; b.appendChild(renderRichText(content)); return b; })()
        : content instanceof HTMLElement
            ? content
            : (() => { const b = document.createElement('div'); b.className = 'chat-bubble'; b.appendChild(renderRichText(String(content ?? ''))); return b; })();
    if (bubble && bubble.classList && !bubble.classList.contains('chat-bubble')) {
        bubble.classList.add('chat-bubble');
    }
    item.appendChild(bubble);

    chatLog.appendChild(item);
    scrollChatToBottom();
}

function scrollChatToBottom() {
    try {
        chatLog?.scrollTo({ top: chatLog.scrollHeight, behavior: 'smooth' });
    } catch {}
}

// Subtle spotlight follow
const spotlight = document.getElementById('spotlight');
if (spotlight) {
    document.addEventListener('mousemove', (e) => {
        spotlight.style.left = `${e.clientX}px`;
        spotlight.style.top = `${e.clientY}px`;
    });
}

// Cursor halo removed per design update

function renderProactiveInsights(payload) {
    if (!payload) return;
    const { title, summary, insights } = payload;
    const container = document.createElement('div');
    container.className = 'chat-bubble proactive-bubble';

    const header = document.createElement('div');
    header.className = 'proactive-header';
    const icon = document.createElement('i');
    icon.className = 'codicon codicon-lightbulb';
    const headerText = document.createElement('span');
    headerText.textContent = title || 'Proactive Suggestions';
    header.appendChild(icon);
    header.appendChild(headerText);
    container.appendChild(header);

    if (summary) {
        const p = document.createElement('div');
        p.className = 'proactive-summary';
        p.appendChild(renderRichText(summary));
        container.appendChild(p);
    }

    if (Array.isArray(insights) && insights.length > 0) {
        const list = document.createElement('ul');
        list.className = 'proactive-list';
        for (const it of insights) {
            const li = document.createElement('li');
            li.className = `proactive-item sev-${it.severity || 'warning'}`;
            const lineInfo = it.line ? ` (line ${it.line})` : '';
            const fileInfo = it.file ? `${it.file}${lineInfo}` : '';
            const title = document.createElement('div');
            title.className = 'proactive-message';
            title.appendChild(renderRichText(`${it.message || ''}${fileInfo ? ` — ${fileInfo}` : ''}`));
            li.appendChild(title);
            if (it.hint) {
                const hint = document.createElement('div');
                hint.className = 'proactive-hint';
                hint.appendChild(renderRichText(it.hint));
                li.appendChild(hint);
            }
            if (it.codeSample) {
                const pre = document.createElement('pre');
                pre.className = 'code-block';
                const code = document.createElement('code');
                code.textContent = it.codeSample;
                pre.appendChild(code);
                li.appendChild(pre);
            }
            list.appendChild(li);
        }
        container.appendChild(list);
    }

    appendChatMessage('ai', container);
}

function updateProactiveToggle(enabled) {
    const toggle = document.getElementById('proactive-toggle');
    if (toggle && toggle instanceof HTMLInputElement) {
        toggle.checked = !!enabled;
    }
}