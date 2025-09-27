const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { OpenAIClient } = require('./ai');
let DiffMatchPatch;
try { DiffMatchPatch = require('diff-match-patch'); } catch {}
const { WEBVIEW_COMMAND_WHITELIST } = require('./src/constants/webview-commands');
const { STEP_STATUS } = require('./src/constants/step-status');
const { getRelativePath } = require('./src/utils/path-utils');
const { DebugService } = require('./src/services/debug-service');
// const { WebviewManager } = require('./src/webview/webview-manager');
const { MessageHandler } = require('./src/webview/message-handler');

/** @type {vscode.OutputChannel | undefined} */
let log;
/** @type {string[]} */
let consoleBuffer = [];
/** @type {{ id: string, prompt: string, context: any, steps: any[], summary: string, title: string } | undefined} */
let activePlan;
/** @type {boolean} */
let isWebviewReady = false;
/** @type {{ webview: vscode.Webview, message: any, type: string }[]} */
let pendingWebviewMessages = [];
/** @type {Map<string, string>} */
let baseSnapshots = new Map();


function postWebviewEvent(target, type, payload) {
    if (!target || typeof type !== 'string' || type.length === 0) {
        logInfo(`postWebviewEvent failed: invalid target or type. target: ${!!target}, type: ${type}`);
        return false;
    }
    const webview = target.webview ? target.webview : target;
    if (!webview || typeof webview.postMessage !== 'function') {
        logInfo(`postWebviewEvent failed: invalid webview. hasWebview: ${!!webview}, hasPostMessage: ${!!(webview && webview.postMessage)}`);
        return false;
    }
    const message = Object.assign({ type }, payload && typeof payload === 'object' ? payload : {});
    try {
        if (!isWebviewReady) {
            pendingWebviewMessages.push({ webview, message, type });
            logInfo(`postWebviewEvent queued (webview not ready): ${type}`);
            return true;
        }
        webview.postMessage(message);
        logInfo(`Message: ${JSON.stringify(message, null, 2)}`);  // ✅ Shows full object
        logInfo(`postWebviewEvent success: ${type} with ${Object.keys(payload || {}).length} payload keys`);
        return true;
    } catch (error) {
        logInfo(`Failed to post webview event ${type}: ${String(error)}`);
        return false;
    }
}

function flushPendingWebviewMessages() {
    if (pendingWebviewMessages.length === 0) return;
    const queued = pendingWebviewMessages.slice();
    pendingWebviewMessages = [];
    for (const item of queued) {
        try {
            item.webview.postMessage(item.message);
            logInfo(`postWebviewEvent flushed: ${item.type}`);
        } catch (error) {
            logInfo(`Failed to flush webview event ${item.type}: ${String(error)}`);
        }
    }
}

 

function logInfo(message) {
    try {
        if (!log) {
            log = vscode.window.createOutputChannel('reAlize');
        }
        const timestamp = new Date().toISOString();
        log.appendLine(`[${timestamp}] ${message}`);
    } catch {}
}

function safeStringifyForLog(value) {
    if (value === undefined) {
        return '';
    }
    if (typeof value === 'string') {
        return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
    }
    try {
        const json = JSON.stringify(value, (key, val) => {
            if (typeof val === 'string') {
                return val.length > 200 ? `${val.slice(0, 200)}…` : val;
            }
            if (Array.isArray(val)) {
                return `Array(${val.length})`;
            }
            if (val && typeof val === 'object') {
                // Show object keys instead of just "Object"
                const keys = Object.keys(val);
                return `{${keys.slice(0, 5).join(', ')}${keys.length > 5 ? '...' : ''}}`;
            }
            return val;
        });
        return json.length > 2000 ? `${json.slice(0, 2000)}…` : json;
    } catch (error) {
        return String(error?.message || value);
    }
}

function logDebug(message, details) {
    if (details !== undefined) {
        logInfo(`[debug] ${message} :: ${safeStringifyForLog(details)}`);
    } else {
        logInfo(`[debug] ${message}`);
    }
}

function getGlobalFilterConfig() {
    try {
        const cfg = vscode.workspace.getConfiguration('reAlize');
        const enabled = cfg.get('filterGlobalRuntime', true);
        const denyList = cfg.get('globalRuntimeDenyList', [
            'global', 'globalThis', 'process', 'Buffer',
            'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout',
            'setInterval', 'clearInterval', 'module', 'exports', 'require',
            '__dirname', '__filename', 'console'
        ]);
        return { enabled, denyList };
    } catch {
        return { enabled: true, denyList: ['process', 'Buffer', 'require', 'module', 'exports', 'global', 'globalThis'] };
    }
}

function shouldHideGlobal(name) {
    const { enabled, denyList } = getGlobalFilterConfig();
    if (!enabled) return false;
    for (const pattern of denyList) {
        if (typeof pattern !== 'string' || pattern.length === 0) continue;
        if (pattern.endsWith('*')) {
            const prefix = pattern.slice(0, -1);
            if (prefix && name.startsWith(prefix)) return true;
        } else if (name === pattern) {
            return true;
        }
    }
    return false;
}

function filterGlobalVariablesArray(vars, scopeName) {
    if (!Array.isArray(vars)) return vars;
    if (!scopeName || typeof scopeName !== 'string') return vars;
    if (!scopeName.toLowerCase().includes('global')) return vars;
    const before = vars.length;
    const filtered = vars.filter(v => v && typeof v.name === 'string' ? !shouldHideGlobal(v.name) : true);
    if (before !== filtered.length) {
        logInfo(`Filtered Global scope: ${before} -> ${filtered.length}`);
    }
    return filtered;
}

// getFirstFrameContext handled by DebugService

// collectDebugInfo handled by DebugService

async function getOrAskForKey(ctx) {
    logDebug('getOrAskForKey.lookup');
    let key = await ctx.secrets.get('openaiApiKey');
    if (!key) {
        logDebug('getOrAskForKey.promptUser');
        key = await vscode.window.showInputBox({
            prompt: 'Enter your OpenAI API key',
            ignoreFocusOut: true,
            password: true
        });
        if (key) {
            await ctx.secrets.store('openaiApiKey', key);
            logDebug('getOrAskForKey.storedKey');
        } else {
            logDebug('getOrAskForKey.cancelled');
        }
    }
    return key;
}

// getBreakpointsSnapshot handled by DebugService (legacy kept for reference)
// getBreakpointsSnapshot handled by DebugService

// getConsoleSnapshot handled by DebugService

// getWorkspaceSnapshot handled by DebugService

// getOpenEditorsSnapshot handled by DebugService

 

 

// gatherRelevantSources handled by DebugService

// readSnippet handled by DebugService

// extractSnippetFromDocument handled by DebugService

// buildDebugContext now handled by DebugService

async function resolveFileUri(file) {
    if (!file) return null;
    if (file.startsWith('file://')) {
        return vscode.Uri.parse(file);
    }
    if (path.isAbsolute(file)) {
        return vscode.Uri.file(file);
    }
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
        return vscode.Uri.file(path.resolve(file));
    }
    for (const folder of folders) {
        const candidate = vscode.Uri.file(path.join(folder.uri.fsPath, file));
        try {
            await vscode.workspace.fs.stat(candidate);
            return candidate;
        } catch {}
    }
    return vscode.Uri.file(path.join(folders[0].uri.fsPath, file));
}

async function executePlanStep(step) {
    if (!step || !step.action) {
        return { status: STEP_STATUS.failed, detail: 'Invalid step definition.' };
    }

    const { action } = step;
    const started = Date.now();
    logDebug('executePlanStep.begin', { stepId: step.id, actionType: action.type });
    try {
        switch (action.type) {
            case 'comment':
                return { status: STEP_STATUS.success, detail: action.message || 'Noted.' };
            case 'command': {
                if (!action.command) throw new Error('Missing VS Code command.');
                await vscode.commands.executeCommand(action.command, ...(Array.isArray(action.arguments) ? action.arguments : []));
                return { status: STEP_STATUS.success, detail: `Command ${action.command} executed.` };
            }
            case 'setBreakpoint': {
                const uri = await resolveFileUri(action.file);
                if (!uri) throw new Error(`Unable to resolve file ${action.file}`);
                const line = Math.max(0, Number(action.line || 1) - 1);
                const column = Math.max(0, Number(action.column || 1) - 1);
                const breakpoint = new vscode.SourceBreakpoint(
                    new vscode.Location(uri, new vscode.Position(line, column)),
                    action.enabled !== false,
                    action.condition,
                    action.hitCondition,
                    action.logMessage
                );
                vscode.debug.addBreakpoints([breakpoint]);
                return { status: STEP_STATUS.success, detail: `Breakpoint added at ${getRelativePath(uri.fsPath)}:${line + 1}` };
            }
            case 'removeBreakpoint': {
                const uri = await resolveFileUri(action.file);
                const line = Math.max(0, Number(action.line || 1) - 1);
                const toRemove = vscode.debug.breakpoints.filter(bp => {
                    if (bp instanceof vscode.SourceBreakpoint) {
                        const sameFile = !uri || bp.location?.uri?.fsPath === uri.fsPath;
                        const sameLine = bp.location?.range?.start?.line === line;
                        return sameFile && sameLine;
                    }
                    return false;
                });
                if (toRemove.length > 0) {
                    vscode.debug.removeBreakpoints(toRemove);
                    return { status: STEP_STATUS.success, detail: `Removed ${toRemove.length} breakpoint(s).` };
                }
                return { status: STEP_STATUS.failed, detail: 'Breakpoint not found.' };
            }
            case 'editFile': {
                const uri = await resolveFileUri(action.file);
                if (!uri) throw new Error(`Unable to resolve file ${action.file}`);
                const approveLabel = 'Apply Changes';
                const cancelLabel = 'Cancel';
                const message = action.rationale || `Allow AI to modify ${getRelativePath(uri.fsPath)}?`;
                const answer = await vscode.window.showInformationMessage(message, { modal: true, detail: action.preview || '' }, approveLabel, cancelLabel);
                if (answer !== approveLabel) {
                    return { status: STEP_STATUS.cancelled, detail: 'User declined changes.' };
                }
                if (typeof action.proposedText === 'string') {
                    const patchResult = await applyAiPatchEdit(uri, { proposedText: action.proposedText });
                    if (!patchResult.ok) {
                        return { status: STEP_STATUS.failed, detail: patchResult.reason || 'Patch could not be applied.' };
                    }
                    return { status: STEP_STATUS.success, detail: `Applied context-aware edit to ${getRelativePath(uri.fsPath)}.` };
                }
                const edit = new vscode.WorkspaceEdit();
                const changes = Array.isArray(action.changes) ? action.changes : [];
                if (changes.length === 0) throw new Error('No changes provided.');
                for (const change of changes) {
                    const range = change.range || {};
                    const startLine = Math.max(0, Number(range.startLine || range.line || 1) - 1);
                    const startCharacter = Math.max(0, Number(range.startColumn || range.column || 1) - 1);
                    const endLineValue = Number(range.endLine);
                    const endColumnValue = Number(range.endColumn);
                    const hasEndLine = Number.isFinite(endLineValue);
                    const hasEndColumn = Number.isFinite(endColumnValue);
                    const endLine = hasEndLine ? Math.max(0, endLineValue - 1) : startLine;
                    const endCharacter = hasEndColumn ? Math.max(0, endColumnValue - 1) : startCharacter;
                    const vscodeRange = new vscode.Range(
                        new vscode.Position(startLine, startCharacter),
                        new vscode.Position(endLine, endCharacter)
                    );
                    const replacement = typeof change.newText === 'string' ? change.newText : typeof change.text === 'string' ? change.text : '';
                    edit.replace(uri, vscodeRange, replacement);
                }
                const applied = await vscode.workspace.applyEdit(edit);
                if (!applied) {
                    return { status: STEP_STATUS.failed, detail: 'Failed to apply workspace edit.' };
                }
                return { status: STEP_STATUS.success, detail: `Applied ${changes.length} change(s) to ${getRelativePath(uri.fsPath)}.` };
            }
            case 'pause':
                await vscode.commands.executeCommand('workbench.action.debug.pause');
                return { status: STEP_STATUS.success, detail: 'Pause command issued.' };
            case 'continue':
                await vscode.commands.executeCommand('workbench.action.debug.continue');
                return { status: STEP_STATUS.success, detail: 'Continue command issued.' };
            case 'stepOver':
                await vscode.commands.executeCommand('workbench.action.debug.stepOver');
                return { status: STEP_STATUS.success, detail: 'Step over executed.' };
            case 'stepInto':
                await vscode.commands.executeCommand('workbench.action.debug.stepInto');
                return { status: STEP_STATUS.success, detail: 'Step into executed.' };
            case 'stepOut':
                await vscode.commands.executeCommand('workbench.action.debug.stepOut');
                return { status: STEP_STATUS.success, detail: 'Step out executed.' };
            case 'restart':
                await vscode.commands.executeCommand('workbench.action.debug.restart');
                return { status: STEP_STATUS.success, detail: 'Restart command issued.' };
            case 'stop':
                await vscode.commands.executeCommand('workbench.action.debug.stop');
                return { status: STEP_STATUS.success, detail: 'Stop command issued.' };
            default:
                throw new Error(`Unknown action type: ${action.type}`);
        }
    } catch (error) {
        logInfo(`executePlanStep error: ${String(error)}`);
        const detail = String(error.message || error);
        logDebug('executePlanStep.failed', { stepId: step.id, actionType: action.type, durationMs: Date.now() - started, detail });
        return { status: STEP_STATUS.failed, detail };
    } finally {
        if (action?.type) {
            logDebug('executePlanStep.end', { stepId: step.id, actionType: action.type, durationMs: Date.now() - started });
        }
    }
}

function activate(context) {
    log = vscode.window.createOutputChannel('reAlize');
    logInfo('reAlize activated');
    logDebug('activate.begin', { extensionPath: context.extensionPath });
    let currentPanel;
    const debugService = new DebugService({ logInfo, logDebug, filterGlobalVariablesArray });

    const openPanel = () => {
        if (currentPanel) {
            try { currentPanel.reveal(vscode.ViewColumn.One); } catch (err) { logInfo(`Error revealing panel: ${String(err)}`); }
            return currentPanel;
        }

        logDebug('openPanel.create');
        isWebviewReady = false;
        pendingWebviewMessages = [];
        const panel = vscode.window.createWebviewPanel(
            'debuggerWebview',
            'reAlize: Control Panel',
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.file(path.join(context.extensionPath, 'media')),
                    vscode.Uri.file(path.join(context.extensionPath, 'node_modules', '@vscode', 'codicons', 'dist'))
                ]
            }
        );

        currentPanel = panel;
        try {
            panel.iconPath = {
                light: vscode.Uri.file(path.join(context.extensionPath, 'media', 'reAlize-light.svg')),
                dark: vscode.Uri.file(path.join(context.extensionPath, 'media', 'reAlize-dark.svg'))
            };
        } catch {}
    panel.onDidDispose(() => { currentPanel = undefined; isWebviewReady = false; pendingWebviewMessages = []; }, null, context.subscriptions);

        const messageHandler = new MessageHandler({
            debugService,
            postWebviewEvent,
            WEBVIEW_COMMAND_WHITELIST,
            STEP_STATUS,
            executePlanStep,
            getOrAskForKey,
            OpenAIClient,
            logDebug,
            logInfo
        });

        const updateButtons = () => {
            const isDebugging = !!vscode.debug.activeDebugSession;
            logDebug('openPanel.updateButtons', { isDebugging });
            postWebviewEvent(panel, 'updateButtons', { isDebugging });
        };

        panel.webview.onDidReceiveMessage(async message => {
            try {
                if (!message || typeof message !== 'object') {
                    return;
                }

                const isReadyMessage = message.request === 'ready';
                const handled = await messageHandler.handle(message, panel, context, { current: consoleBuffer });
                if (isReadyMessage) {
                    isWebviewReady = true;
                    flushPendingWebviewMessages();
                    try {
                        postWebviewEvent(panel, 'ping', { note: 'webview ready acknowledged by extension' });
                    } catch {}
                }
                if (handled) {
                    if (message && typeof message === 'object' && message.command && WEBVIEW_COMMAND_WHITELIST.has(message.command)) {
                        setTimeout(() => { try { gatherAndSendDebugInfo(); } catch {} }, 100);
                    }
                    return;
                }
                logDebug('webview.messageReceived', { type: message.type, command: message.command, request: message.request });
                if (typeof message.command === 'string') {
                    if (WEBVIEW_COMMAND_WHITELIST.has(message.command)) {
                        await vscode.commands.executeCommand(message.command, ...(Array.isArray(message.arguments) ? message.arguments : []));
                        setTimeout(() => { try { gatherAndSendDebugInfo(); } catch {} }, 100);
                        return;
                    }
                    logInfo(`Ignoring unsupported webview command: ${message.command}`);
                }

                switch (message.request) {
                    case 'debugInfo':
                        await gatherAndSendDebugInfo();
                        return;
                    case 'breakpoints':
                        pushBreakpoints();
                        return;
                    case 'console':
                        pushConsole();
                        return;
                    case 'setBreakpoint': {
                        const editor = vscode.window.activeTextEditor;
                        if (!editor) {
                            vscode.window.showInformationMessage('No active editor to set a breakpoint.');
                            return;
                        }
                        const uri = editor.document.uri;
                        const line = editor.selection.active.line;
                        const bp = new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line, 0)), true);
                        vscode.debug.addBreakpoints([bp]);
                        pushBreakpoints();
                        return;
                    }
                    case 'startPlan': {
                        const promptText = typeof message.prompt === 'string' ? message.prompt.trim() : '';
                        const requestId = Date.now().toString();
                        if (!promptText) {
                            logDebug('startPlan.rejectedPrompt', { requestId });
                            postWebviewEvent(panel, 'planError', { message: 'Describe what you need help with first.' });
                            vscode.window.showWarningMessage('Please describe the issue before asking the AI.');
                            return;
                        }
                        logDebug('startPlan.received', { requestId, promptLength: promptText.length });
                        try {
                            const session = vscode.debug.activeDebugSession;
                            logDebug('startPlan.sessionState', { requestId, hasSession: !!session });
                            const apiKey = await getOrAskForKey(context);
                            if (!apiKey) {
                                postWebviewEvent(panel, 'planError', { message: 'OpenAI API key is required.' });
                                logDebug('startPlan.missingApiKey', { requestId });
                                return;
                            }
                            postWebviewEvent(panel, 'planLoading', { prompt: promptText });
                            logDebug('startPlan.planLoadingSent', { requestId });
                        const contextStarted = Date.now();
                        // Capture base snapshots for open editors before building context
                        try {
                            for (const editor of vscode.window.visibleTextEditors) {
                                if (editor && editor.document && editor.document.uri && editor.document.uri.scheme === 'file') {
                                    baseSnapshots.set(editor.document.uri.fsPath, editor.document.getText());
                                }
                            }
                        } catch {}
                        const contextPayload = await debugService.buildDebugContext(session, promptText, { consoleBuffer });
                            logDebug('startPlan.contextReady', {
                                requestId,
                                durationMs: Date.now() - contextStarted,
                                callStack: contextPayload.callStack?.length || 0,
                                scopes: contextPayload.scopes?.length || 0,
                                relevantSources: contextPayload.relevantSources?.length || 0
                            });
                            const client = new OpenAIClient(apiKey, (event, data) => {
                                const payload = data && typeof data === 'object' ? { requestId, ...data } : { requestId };
                                logDebug(`openai.${event}`, payload);
                            });
                            const planStarted = Date.now();
                            const planResponse = await client.generatePlan(contextPayload);
                            try {
                                logInfo(`Plan JSON: ${typeof planResponse.__raw === 'string' ? planResponse.__raw : JSON.stringify(planResponse)}`);
                            } catch {}
                            const planDuration = Date.now() - planStarted;
                            logDebug('startPlan.planReceived', { requestId, durationMs: planDuration, steps: planResponse.steps?.length || 0 });
                            activePlan = {
                                id: requestId,
                                prompt: promptText,
                                context: contextPayload,
                                steps: (planResponse.steps || []).map(step => ({
                                    ...step,
                                    status: STEP_STATUS.pending,
                                    detail: step.detail || ''
                                })),
                                summary: planResponse.summary || '',
                                explanation: planResponse.explanation || '',
                                title: planResponse.title || 'AI Debug Plan'
                            };
                            
                            logDebug('startPlan.sendingPlanReady', { requestId, stepsCount: activePlan.steps.length });
                            const sent = postWebviewEvent(panel, 'planReady', {
                                plan: {
                                    id: activePlan.id,
                                    title: activePlan.title,
                                    summary: activePlan.summary,
                                    explanation: activePlan.explanation,
                                    steps: activePlan.steps.map(({ id, label, status, detail, action }) => ({ id, label, status, detail, action }))
                                },
                                context: contextPayload,
                                raw: planResponse && typeof planResponse.__raw === 'string' ? planResponse.__raw : undefined
                            });
                            
                            if (!sent) {
                                logInfo('Failed to send planReady message to webview');
                                postWebviewEvent(panel, 'planError', { message: 'Failed to send plan to webview' });
                            } else {
                                logDebug('startPlan.planReadySent', { requestId });
                            }
                        } catch (error) {
                            const errorMessage = String(error?.message || error);
                            logInfo(`Failed to generate plan: ${errorMessage}`);
                            logDebug('startPlan.error', { requestId, error: errorMessage });
                            postWebviewEvent(panel, 'planError', { message: errorMessage });
                        }
                        return;
                    }
                    case 'executeStep': {
                        if (!activePlan) {
                            postWebviewEvent(panel, 'planError', { message: 'No active plan.' });
                            return;
                        }
                        const stepId = message.stepId;
                        const step = activePlan.steps.find(s => s.id === stepId);
                        if (!step) {
                            postWebviewEvent(panel, 'planError', { message: 'Step not found.' });
                            return;
                        }
                        step.status = STEP_STATUS.running;
                        postWebviewEvent(panel, 'planStepUpdate', { stepId: step.id, status: step.status });
                        const result = await executePlanStep(step);
                        step.status = result.status;
                        step.detail = result.detail;
                        postWebviewEvent(panel, 'planStepUpdate', { stepId: step.id, status: step.status, detail: step.detail });
                        if (result.status === STEP_STATUS.success || result.status === STEP_STATUS.failed) {
                            const session = vscode.debug.activeDebugSession;
                            const contextPayload = await debugService.buildDebugContext(session, activePlan.prompt, { consoleBuffer });
                            activePlan.context = contextPayload;
                            postWebviewEvent(panel, 'contextSnapshot', { context: contextPayload });
                        }
                        return;
                    }
                    case 'refreshContext': {
                        const session = vscode.debug.activeDebugSession;
                        const contextPayload = await debugService.buildDebugContext(session, typeof message.prompt === 'string' ? message.prompt : '', { consoleBuffer });
                        if (activePlan) {
                            activePlan.context = contextPayload;
                        }
                        postWebviewEvent(panel, 'contextSnapshot', { context: contextPayload });
                        return;
                    }
                    case 'ready': {
                        updateButtons();
                        pushBreakpoints();
                        pushConsole();
                        await gatherAndSendDebugInfo();
                        return;
                    }
                    default:
                        return;
                }
            } catch (error) {
                const errorMessage = String(error?.message || error);
                logInfo(`Webview message error: ${errorMessage}`);
                if (/command '\\w[\\w\\.]*' not found/i.test(errorMessage)) {
                    vscode.window.showInformationMessage('That action requires an active debug session. Start debugging and try again.');
                } else {
                    vscode.window.showErrorMessage(`reAlize webview error: ${errorMessage}`);
                }
            }
        }, undefined, context.subscriptions);

        panel.webview.html = getWebviewContent(panel.webview, context.extensionPath);

        updateButtons();
        pushBreakpoints();
        pushConsole();
        void (async () => {
            try {
                await gatherAndSendDebugInfo();
            } catch (err) {
                logInfo(`Initial debug info sync failed: ${String(err?.message || err)}`);
            }
        })();

        context.subscriptions.push(vscode.debug.onDidStartDebugSession(session => {
            logDebug('debugSession.started', { type: session.type, name: session.name });
            updateButtons();
        }));
        context.subscriptions.push(vscode.debug.onDidTerminateDebugSession(session => {
            logDebug('debugSession.terminated', { type: session.type, name: session.name });
            updateButtons();
        }));
        context.subscriptions.push(vscode.debug.onDidChangeActiveDebugSession(session => {
            logDebug('debugSession.changed', { hasSession: !!session, type: session?.type, name: session?.name });
            updateButtons();
        }));


        function pushBreakpoints() {
            try {
                const snapshot = debugService.getBreakpointsSnapshot();
                logDebug('pushBreakpoints', { count: snapshot.length });
                postWebviewEvent(panel, 'updateBreakpoints', { breakpoints: snapshot });
            } catch (err) {
                logInfo(`pushBreakpoints error: ${String(err)}`);
            }
        }

        function pushConsole() {
            try {
                const lines = debugService.getConsoleSnapshot(consoleBuffer);
                logDebug('pushConsole', { lines: lines.length });
                postWebviewEvent(panel, 'updateConsole', { lines });
            } catch (err) {
                logInfo(`pushConsole error: ${String(err)}`);
            }
        }

        return panel;
    };

    context.subscriptions.push(vscode.commands.registerCommand('reAlize.open', openPanel));

    // Command: Update/Validate stored OpenAI API key
    context.subscriptions.push(vscode.commands.registerCommand('reAlize.updateApiKey', async () => {
        try {
            logDebug('updateApiKey.invoked');
            const current = await context.secrets.get('openaiApiKey');
            const placeholder = current && typeof current === 'string' && current.length > 6
                ? `${current.slice(0, 3)}…${current.slice(-2)} (stored)`
                : 'Enter your OpenAI API key';
            const key = await vscode.window.showInputBox({
                prompt: 'Enter your OpenAI API key',
                ignoreFocusOut: true,
                password: true,
                placeHolder: placeholder,
                value: ''
            });
            if (!key) {
                vscode.window.showInformationMessage('API key update cancelled.');
                logDebug('updateApiKey.cancelled');
                return;
            }

            // Validate the key via a lightweight API call
            let valid = false;
            try {
                const client = new OpenAIClient(key, (event, data) => logDebug(`openai.${event}`, data));
                await client.chat('ping');
                valid = true;
            } catch (err) {
                valid = false;
                logInfo(`API key validation failed: ${String(err?.message || err)}`);
            }

            if (!valid) {
                const retry = 'Try Again';
                const cancel = 'Cancel';
                const choice = await vscode.window.showErrorMessage('Invalid OpenAI API key. Please try again.', retry, cancel);
                if (choice === retry) {
                    await vscode.commands.executeCommand('reAlize.updateApiKey');
                }
                return;
            }

            await context.secrets.store('openaiApiKey', key);
            vscode.window.showInformationMessage('OpenAI API key updated.');
            logDebug('updateApiKey.stored');
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to update API key: ${String(error?.message || error)}`);
        }
    }));

    context.subscriptions.push(vscode.debug.onDidStartDebugSession(session => {
        logDebug('debugSession.autopen', { type: session.type, name: session.name });
        if (!currentPanel) {
            openPanel();
        }
    }));

    const gatherAndSendDebugInfo = async () => {
        if (!currentPanel) {
            logDebug('gatherAndSendDebugInfo.skippedNoPanel');
            return;
        }
        logDebug('gatherAndSendDebugInfo.begin');
        const session = vscode.debug.activeDebugSession;
        if (!session) {
            postWebviewEvent(currentPanel, 'updateDebugInfo', { callStack: [], variables: [] });
            logDebug('gatherAndSendDebugInfo.noSession');
            return;
        }

        const result = await debugService.collectDebugInfo(session, { includeAllVariables: false });
        const callStack = result?.callStack || [];
        const variables = result?.variables || [];
        postWebviewEvent(currentPanel, 'updateDebugInfo', { callStack, variables });
        logDebug('gatherAndSendDebugInfo.end', { callStack: callStack.length, scopes: variables.length });
    };

    context.subscriptions.push(
        vscode.debug.registerDebugAdapterTrackerFactory('*', {
            createDebugAdapterTracker() {
                return {
                    onDidSendMessage(message) {
                        try {
                            if (message && message.type === 'event') {
                                const event = message.event;
                                if (event === 'stopped') {
                                    if (currentPanel) gatherAndSendDebugInfo();
                                } else if (event === 'continued' || event === 'terminated' || event === 'exited') {
                                    if (currentPanel) postWebviewEvent(currentPanel, 'updateDebugInfo', { callStack: [], variables: [] });
                                } else if (event === 'output') {
                                    const body = message.body || {};
                                    const text = typeof body.output === 'string' ? body.output : '';
                                    if (text) {
                                        const lines = text.split(/\r?\n/);
                                        consoleBuffer.push(...lines.filter(Boolean));
                                        if (consoleBuffer.length > 1000) {
                                            consoleBuffer = consoleBuffer.slice(-1000);
                                        }
                                        logDebug('debugAdapter.output', { lines: lines.length });
                                    }
                                }
                            }
                        } catch (err) {
                            logInfo(`DebugAdapterTracker error: ${String(err)}`);
                        }
                    }
                };
            }
        })
    );

    const commandGatherDebugInfo = async () => {
        logDebug('commandGatherDebugInfo.invoked');
        const session = vscode.debug.activeDebugSession;
        if (!session) {
            vscode.window.showInformationMessage('No active debug session.');
            logDebug('commandGatherDebugInfo.noSession');
            return;
        }

        const result = await debugService.collectDebugInfo(session, { includeAllVariables: true });
        const debugInfo = result?.variables || [];
        if (!debugInfo || (Array.isArray(debugInfo) && debugInfo.length === 0)) {
            vscode.window.showInformationMessage('No stack frames available. Pause the debugger and try again.');
            logDebug('commandGatherDebugInfo.empty');
            return;
        }

        const content = JSON.stringify(debugInfo, null, 2);
        const document = await vscode.workspace.openTextDocument({ content, language: 'json' });
        await vscode.window.showTextDocument(document, vscode.ViewColumn.Two);
        logDebug('commandGatherDebugInfo.completed', { scopes: debugInfo.length });
    };

    context.subscriptions.push(vscode.commands.registerCommand('reAlize.gatherDebugInfo', commandGatherDebugInfo));

    context.subscriptions.push(vscode.debug.onDidChangeBreakpoints(() => {
        try { if (currentPanel) { /* reserved for future UI updates */ } } catch {}
    }));
}

function getWebviewContent(webview, extensionPath) {
    const htmlPath = path.join(extensionPath, 'media', 'webview.html');
    let htmlContent = fs.readFileSync(htmlPath, 'utf8');

    const cssUri = webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'media', 'webview.css')));
    const jsUri = webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'media', 'webview.js')));
    const codiconCssUri = webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css')));

    htmlContent = htmlContent.replace('${cssUri}', cssUri.toString());
    htmlContent = htmlContent.replace('${jsUri}', jsUri.toString());
    htmlContent = htmlContent.replace('${codiconCssUri}', codiconCssUri.toString());

    return htmlContent;
}

function deactivate() {}

module.exports = { activate, deactivate };

/**
 * Apply AI-proposed edit using context-aware patches.
 * Prefers diff-match-patch if available. Falls back to full replace when base is missing.
 * @param {import('vscode').Uri} uri
 * @param {{ proposedText?: string }} opts
 */
async function applyAiPatchEdit(uri, opts) {
    try {
        const doc = await vscode.workspace.openTextDocument(uri);
        const current = doc.getText();
        const base = baseSnapshots.get(uri.fsPath) || current;
        const proposed = typeof opts.proposedText === 'string' ? opts.proposedText : '';

        // If no diff library, do a safe full replace
        if (!DiffMatchPatch) {
            const edit = new vscode.WorkspaceEdit();
            edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(current.length)), proposed);
            const ok = await vscode.workspace.applyEdit(edit);
            return { ok, reason: ok ? undefined : 'applyEdit-failed' };
        }

        const dmp = new DiffMatchPatch();
        // Conservative thresholds to avoid misplacement
        dmp.Match_Distance = 1000;
        dmp.Match_Threshold = 0.5;
        dmp.Patch_DeleteThreshold = 0.5;
        const patches = dmp.patch_make(base, proposed);
        const result = dmp.patch_apply(patches, current);
        const patched = result[0];
        const statuses = result[1];
        if (!Array.isArray(statuses) || !statuses.every(Boolean)) {
            return { ok: false, reason: 'patch-conflict', preview: patched };
        }

        if (patched === current) {
            return { ok: true };
        }

        const edit = new vscode.WorkspaceEdit();
        edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(current.length)), patched);
        const ok = await vscode.workspace.applyEdit(edit);
        return { ok, reason: ok ? undefined : 'applyEdit-failed' };
    } catch (error) {
        logInfo(`applyAiPatchEdit error: ${String(error?.message || error)}`);
        return { ok: false, reason: String(error?.message || error) };
    }
}