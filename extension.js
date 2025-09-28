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
/** @type {number} */
let lastAutoFollowAt = 0;
/** @type {boolean} */
let autoFollowInProgress = false;
/** @type {{ webview: vscode.Webview, message: any, type: string }[]} */
let pendingWebviewMessages = [];
/** @type {Map<string, string>} */
let baseSnapshots = new Map();
/** Digest of last insights payload to suppress duplicates */
let lastProactiveDigest = '';
let lastProactiveDigestAt = 0;
/** Store last few insights for better deduplication */
let lastProactiveInsights = [];
/** @type {NodeJS.Timeout | undefined} */
let proactiveTimer;
/** @type {vscode.Disposable | undefined} */
let proactiveEditDisposable;
/** Timestamp of last backoff reset to throttle frequent resets */
let lastBackoffResetAt = 0;
/** Ensure we only hint about missing API key once per session */
let postedApiKeyNotice = false;
/** Track consecutive API failures to prevent infinite loops */
let consecutiveApiFailures = 0;
/** Flag to pause proactive checks during manual plan generation */
let isManualPlanGenerating = false;
/** Track active proactive engine instance to avoid double-start */
let proactiveEngineId = 0;
/** Last time we invoked OpenAI for proactive mode (ms) */
let lastProactiveOpenAiAt = 0;
// Note: isProactiveRunning reserved for future UI indicators

/** Fibonacci-based backoff system for proactive insights and empty-issue plans */
let issueSimilarityTracker = {
    currentBackoffLevel: 0,
    lastSimilarIssueTime: 0,
    consecutiveSimilarIssues: 0,
    fibonacciSequence: [1, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233, 377, 610], // 15 levels
    maxBackoffLevel: 10, // Will be updated from config
    baseIntervalMs: 15000, // Will be updated from config
    resetThresholdMs: 300000, // Will be updated from config
    similarityThreshold: 0.7 // Will be updated from config
};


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

/**
 * Calculate similarity score between two insight arrays
 * Returns a score between 0 (completely different) and 1 (identical)
 */
function calculateInsightSimilarity(insights1, insights2) {
    if (!Array.isArray(insights1) || !Array.isArray(insights2)) return 0;
    if (insights1.length === 0 && insights2.length === 0) return 1;
    if (insights1.length === 0 || insights2.length === 0) return 0;
    
    let totalSimilarity = 0;
    let comparisons = 0;
    
    for (const insight1 of insights1) {
        for (const insight2 of insights2) {
            if (typeof insight1 === 'object' && typeof insight2 === 'object') {
                // Compare key fields for similarity
                const message1 = String(insight1.message || '').toLowerCase();
                const message2 = String(insight2.message || '').toLowerCase();
                const severity1 = String(insight1.severity || '');
                const severity2 = String(insight2.severity || '');
                const file1 = String(insight1.file || '');
                const file2 = String(insight2.file || '');
                
                let similarity = 0;
                
                // Message similarity (weighted most heavily)
                if (message1 && message2) {
                    const words1 = message1.split(/\s+/);
                    const words2 = message2.split(/\s+/);
                    const commonWords = words1.filter(word => words2.includes(word));
                    similarity += (commonWords.length / Math.max(words1.length, words2.length)) * 0.6;
                }
                
                // Severity match
                if (severity1 === severity2) similarity += 0.2;
                
                // File match
                if (file1 === file2 && file1) similarity += 0.2;
                
                totalSimilarity += similarity;
                comparisons++;
            }
        }
    }
    
    return comparisons > 0 ? totalSimilarity / comparisons : 0;
}

/**
 * Compute a stable digest for a set of insights to suppress duplicates.
 * We normalize by sorting and keeping key fields only.
 */
function computeInsightsDigest(insights) {
    try {
        if (!Array.isArray(insights)) return '';
        const norm = insights
            .map(it => ({
                s: String(it.severity || ''),
                m: String(it.message || '').toLowerCase().slice(0, 140),
                f: String(it.file || ''),
                l: Number.isFinite(it.line) ? it.line : 0
            }))
            .sort((a, b) => (a.f.localeCompare(b.f) || a.l - b.l || a.m.localeCompare(b.m)));
        return JSON.stringify(norm);
    } catch {
        return '';
    }
}

/**
 * Update backoff level based on similarity detection
 */
function updateBackoffLevel(isSimilar) {
    const now = Date.now();
    const timeSinceLastSimilar = now - issueSimilarityTracker.lastSimilarIssueTime;
    
    if (isSimilar) {
        issueSimilarityTracker.consecutiveSimilarIssues++;
        issueSimilarityTracker.lastSimilarIssueTime = now;
        
        // Increase backoff level using Fibonacci sequence
        const maxAllowedLevel = Math.min(
            issueSimilarityTracker.maxBackoffLevel,
            Math.max(0, issueSimilarityTracker.fibonacciSequence.length - 1)
        );
        if (issueSimilarityTracker.currentBackoffLevel < maxAllowedLevel) {
            issueSimilarityTracker.currentBackoffLevel++;
        }
        
        logDebug('backoff.similarIssue', {
            consecutiveSimilar: issueSimilarityTracker.consecutiveSimilarIssues,
            backoffLevel: issueSimilarityTracker.currentBackoffLevel,
            nextIntervalMs: getCurrentBackoffInterval()
        });
    } else {
        // Reset backoff if enough time has passed without similar issues
        if (timeSinceLastSimilar > issueSimilarityTracker.resetThresholdMs) {
            issueSimilarityTracker.currentBackoffLevel = 0;
            issueSimilarityTracker.consecutiveSimilarIssues = 0;
            logDebug('backoff.reset', { timeSinceLastSimilar });
        }
    }
}

/**
 * Get current backoff interval in milliseconds
 */
function getCurrentBackoffInterval() {
    const level = Math.min(
        issueSimilarityTracker.currentBackoffLevel,
        Math.max(0, issueSimilarityTracker.fibonacciSequence.length - 1)
    );
    const fibonacciMultiplier = issueSimilarityTracker.fibonacciSequence[level] || 1;
    return issueSimilarityTracker.baseIntervalMs * fibonacciMultiplier;
}

/**
 * Reset backoff system (called when proactive mode is restarted)
 */
function resetBackoffSystem() {
    issueSimilarityTracker.currentBackoffLevel = 0;
    issueSimilarityTracker.consecutiveSimilarIssues = 0;
    issueSimilarityTracker.lastSimilarIssueTime = 0;
    logDebug('backoff.resetSystem');
}

/**
 * Decide whether a text document change should reset the proactive backoff.
 * Filters out non-file schemes, generated/third-party folders, trivial whitespace-only edits,
 * and throttles resets to at most once every 5 seconds.
 * @param {import('vscode').TextDocumentChangeEvent} e
 */
function shouldResetBackoffForChange(e) {
    try {
        if (!e || !e.document) return false;
        const doc = e.document;
        if (doc.uri.scheme !== 'file') return false;
        const fsPath = doc.uri.fsPath || '';
        // Ignore common generated/third-party directories
        const ignored = ['node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor', '.next', 'coverage', 'tmp'];
        for (const p of ignored) {
            if (fsPath.includes(`${path.sep}${p}${path.sep}`)) {
                return false;
            }
        }
        // Require substantive changes
        if (!Array.isArray(e.contentChanges) || e.contentChanges.length === 0) return false;
        let significant = false;
        for (const change of e.contentChanges) {
            const text = typeof change.text === 'string' ? change.text : '';
            const hasNonWhitespace = /\S/.test(text);
            const rangeLength = Number.isFinite(change.rangeLength) ? change.rangeLength : 0;
            const hasRange = change.range && (rangeLength > 0 || (change.range.start && change.range.end && (change.range.start.line !== change.range.end.line || change.range.start.character !== change.range.end.character)));
            if (hasNonWhitespace || hasRange) { significant = true; break; }
        }
        if (!significant) return false;
        // Throttle resets
        const now = Date.now();
        if (now - lastBackoffResetAt < 5000) return false;
        lastBackoffResetAt = now;
        return true;
    } catch {
        return false;
    }
}

/**
 * Schedule next proactive check with current backoff interval
 */
function scheduleNextProactiveCheck(ctx, panel, debugSvc) {
    const myEngineId = proactiveEngineId;
    if (proactiveTimer) {
        clearTimeout(proactiveTimer);
        proactiveTimer = undefined;
    }
    
    const nextInterval = getCurrentBackoffInterval();
    logDebug('backoff.scheduleNext', { 
        intervalMs: nextInterval, 
        backoffLevel: issueSimilarityTracker.currentBackoffLevel 
    });
    
    proactiveTimer = setTimeout(() => {
        if (myEngineId !== proactiveEngineId) {
            logDebug('backoff.staleTimerIgnored', { myEngineId, proactiveEngineId });
            return;
        }
        // Run the tick function and then schedule the next one
        const tick = async () => {
            try {
                if (!panel) return;
                if (myEngineId !== proactiveEngineId) return;
                
                // Guard against too many consecutive failures
                if (consecutiveApiFailures >= 5) {
                    logInfo('Proactive checks disabled due to consecutive API failures');
                    return;
                }
                // Pause during manual plan generation
                if (isManualPlanGenerating) {
                    logDebug('proactive.pausedForManualPlan');
                    scheduleNextProactiveCheck(ctx, panel, debugSvc);
                    return;
                }
                
                const proactiveContext = await debugSvc.buildProactiveContext();
                if (!proactiveContext || !Array.isArray(proactiveContext.openEditors) || proactiveContext.openEditors.length === 0) {
                    return; // nothing to analyze
                }
                
                // Fetch API key without prompting to avoid interrupting the user
                const key = await ctx.secrets.get('openaiApiKey');
                if (!key) {
                    scheduleNextProactiveCheck(ctx, panel, debugSvc);
                    return;
                }
                
                // Enforce proactive cooldown (not applied to manual plan requests)
                const now = Date.now();
                if (now - lastProactiveOpenAiAt < 30000) {
                    logDebug('proactive.cooldownActive', { remainingMs: 30000 - (now - lastProactiveOpenAiAt) });
                    scheduleNextProactiveCheck(ctx, panel, debugSvc);
                    return;
                }

                const client = new OpenAIClient(key, (event, data) => logDebug(`openai.${event}`, data));
                lastProactiveOpenAiAt = now;
                const result = await client.generateProactiveInsights(proactiveContext);
                
                // Reset failure counter on successful API call
                consecutiveApiFailures = 0;
                
                // Enhanced similarity detection with Fibonacci backoff
                if (Array.isArray(result.insights) && result.insights.length > 0) {
                    // Strong digest-based deduplication (30s window)
                    const digest = computeInsightsDigest(result.insights);
                    const now = Date.now();
                    if (digest && digest === lastProactiveDigest && (now - lastProactiveDigestAt) < 30000) {
                        logDebug('proactive.skippedDigestDuplicate', { windowMs: now - lastProactiveDigestAt });
                        scheduleNextProactiveCheck(ctx, panel, debugSvc);
                        return;
                    }
                    let isSimilar = false;
                    let maxSimilarity = 0;
                    
                    // Check similarity against recent insights
                    for (const prev of lastProactiveInsights) {
                        if (Array.isArray(prev.insights)) {
                            const similarity = calculateInsightSimilarity(prev.insights, result.insights);
                            maxSimilarity = Math.max(maxSimilarity, similarity);
                            if (similarity > issueSimilarityTracker.similarityThreshold) {
                                isSimilar = true;
                                break;
                            }
                        }
                    }
                    
                    // Update backoff level based on similarity
                    updateBackoffLevel(isSimilar);
                    
                    if (isSimilar) {
                        logDebug('proactive.similarDetected', { 
                            insightsCount: result.insights.length, 
                            maxSimilarity: Math.round(maxSimilarity * 100) + '%',
                            backoffLevel: issueSimilarityTracker.currentBackoffLevel,
                            nextIntervalMs: getCurrentBackoffInterval()
                        });
                        
                        // Schedule next check with backoff interval
                        scheduleNextProactiveCheck(ctx, panel, debugSvc);
                        return; // Skip similar insights
                    }
                    
                    // Store this insight set for future comparison (keep last 3)
                    lastProactiveInsights.push({
                        insights: result.insights,
                        timestamp: Date.now()
                    });
                    if (lastProactiveInsights.length > 3) {
                        lastProactiveInsights = lastProactiveInsights.slice(-3);
                    }
                    
                    lastProactiveDigest = digest;
                    lastProactiveDigestAt = Date.now();
                    postWebviewEvent(panel, 'proactiveInsights', {
                        title: result.title,
                        summary: result.summary,
                        insights: result.insights,
                        timestamp: proactiveContext.timestamp,
                        backoffInfo: {
                            level: issueSimilarityTracker.currentBackoffLevel,
                            nextIntervalMs: getCurrentBackoffInterval(),
                            consecutiveSimilar: issueSimilarityTracker.consecutiveSimilarIssues
                        }
                    });
                    
                    // Reset backoff on new/different insights
                    if (issueSimilarityTracker.currentBackoffLevel > 0) {
                        logDebug('backoff.resetOnNewInsights', { 
                            previousLevel: issueSimilarityTracker.currentBackoffLevel 
                        });
                        issueSimilarityTracker.currentBackoffLevel = 0;
                        issueSimilarityTracker.consecutiveSimilarIssues = 0;
                    }
                } else {
                    // Treat empty insights as similar (no actionable change)
                    updateBackoffLevel(true);
                }
            } catch (err) {
                consecutiveApiFailures++;
                logInfo(`proactive.tick error (${consecutiveApiFailures}/5): ${String(err)}`);
            }
        };
        
        void tick();
    }, nextInterval);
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
                const args = Array.isArray(action.arguments) ? action.arguments : [];
                let resolvedCommand = action.command;
                // Normalize common debug command alias: workbench.debug.* → workbench.action.debug.*
                if (typeof resolvedCommand === 'string' && resolvedCommand.startsWith('workbench.debug.')) {
                    resolvedCommand = 'workbench.action.debug.' + resolvedCommand.slice('workbench.debug.'.length);
                }
                await vscode.commands.executeCommand(resolvedCommand, ...args);
                const display = resolvedCommand === action.command ? action.command : `${action.command} → ${resolvedCommand}`;
                return { status: STEP_STATUS.success, detail: `Command ${display} executed.` };
            }
            case 'start':
                await vscode.commands.executeCommand('workbench.action.debug.start');
                return { status: STEP_STATUS.success, detail: 'Start command issued.' };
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
                const message = action.rationale || `Apply reAlize intelligent refactoring to ${getRelativePath(uri.fsPath)}?`;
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
            case 'sequence': {
                const subSteps = Array.isArray(action.steps) ? action.steps.filter(s => s && typeof s === 'object') : [];
                if (subSteps.length === 0) {
                    return { status: STEP_STATUS.failed, detail: 'Sequence has no steps.' };
                }
                let executed = 0;
                for (let i = 0; i < subSteps.length; i++) {
                    const sub = subSteps[i];
                    const syntheticStep = { id: `${step.id}/${i + 1}`, action: sub };
                    const res = await executePlanStep(syntheticStep);
                    if (res.status !== STEP_STATUS.success) {
                        return { status: STEP_STATUS.failed, detail: `Sequence failed at step ${i + 1}: ${res.detail || 'unknown error'}` };
                    }
                    executed++;
                }
                return { status: STEP_STATUS.success, detail: `Executed sequence with ${executed} sub-step(s).` };
            }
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
    panel.onDidDispose(() => { currentPanel = undefined; isWebviewReady = false; pendingWebviewMessages = []; try { if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = undefined; } if (proactiveEditDisposable) { proactiveEditDisposable.dispose(); proactiveEditDisposable = undefined; } } catch {} }, null, context.subscriptions);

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
                // If a manual plan is requested, pause proactive checks and notify the user
                const isStartPlan = message.request === 'startPlan';
                if (isStartPlan) {
                    try { isManualPlanGenerating = true; logDebug('manualPlan.begin'); } catch {}
                    try { vscode.window.showInformationMessage('reAlize: Sending plan request to reAlize...'); } catch {}
                }

                let handled;
                try {
                    handled = await messageHandler.handle(message, panel, context, { current: consoleBuffer });
                } finally {
                    if (isStartPlan) {
                        try { isManualPlanGenerating = false; logDebug('manualPlan.end'); } catch {}
                    }
                }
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
                        
                        // Pause proactive checks during manual plan generation
                        isManualPlanGenerating = true;
                        logDebug('startPlan.pausedProactive', { requestId });
                        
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
                        // Send current proactive state
                        const cfg = vscode.workspace.getConfiguration('reAlize');
                        const enabled = cfg.get('proactiveChecks.enabled', false);
                        postWebviewEvent(panel, 'proactiveState', { enabled });
                        return;
                    }
                    case 'applyBreakpointsBatch': {
                        try {
                            const items = Array.isArray(message.items) ? message.items : [];
                            const breakpoints = [];
                            for (const it of items) {
                                if (!it || typeof it !== 'object') continue;
                                const uri = await resolveFileUri(it.file);
                                if (!uri) continue;
                                const line = Math.max(0, Number(it.line || 1) - 1);
                                const col = Math.max(0, Number(it.column || 1) - 1);
                                const bp = new vscode.SourceBreakpoint(
                                    new vscode.Location(uri, new vscode.Position(line, col)),
                                    it.enabled !== false,
                                    it.condition,
                                    it.hitCondition,
                                    it.logMessage
                                );
                                breakpoints.push(bp);
                            }
                            if (breakpoints.length) vscode.debug.addBreakpoints(breakpoints);
                            pushBreakpoints();
                            postWebviewEvent(panel, 'batchApplyResult', { applied: breakpoints.length });
                        } catch (e) {
                            logInfo(`applyBreakpointsBatch error: ${String(e)}`);
                            postWebviewEvent(panel, 'batchApplyResult', { applied: 0, error: String(e?.message || e) });
                        }
                        return;
                    }
					case 'removeBreakpointsBatch': {
						try {
							const items = Array.isArray(message.items) ? message.items : [];
							const toRemove = [];
							const uniq = new Set();
							for (const it of items) {
								if (!it || typeof it !== 'object') continue;
								const uri = await resolveFileUri(it.file);
								if (!uri) continue;
								const hasLine = Number.isFinite(Number(it.line));
								if (!hasLine) continue;
								const line = Math.max(0, Number(it.line) - 1);
								for (const bp of vscode.debug.breakpoints) {
									if (bp instanceof vscode.SourceBreakpoint) {
									const sameFile = bp.location && bp.location.uri && bp.location.uri.fsPath === uri.fsPath;
										const sameLine = bp.location && bp.location.range && bp.location.range.start && bp.location.range.start.line === line;
										if (sameFile && sameLine) {
											if (!uniq.has(bp)) { uniq.add(bp); toRemove.push(bp); }
										}
									}
								}
							}
							if (toRemove.length > 0) {
								vscode.debug.removeBreakpoints(toRemove);
							}
							pushBreakpoints();
							postWebviewEvent(panel, 'batchRemoveResult', { removed: toRemove.length });
						} catch (e) {
							logInfo(`removeBreakpointsBatch error: ${String(e)}`);
							postWebviewEvent(panel, 'batchRemoveResult', { removed: 0, error: String(e?.message || e) });
						}
						return;
					}
                    case 'getProactiveState': {
                        const cfg = vscode.workspace.getConfiguration('reAlize');
                        const enabled = cfg.get('proactiveChecks.enabled', false);
                        postWebviewEvent(panel, 'proactiveState', { enabled });
                        return;
                    }
                    case 'toggleProactive': {
                        const enabled = !!message.enabled;
                        const cfg = vscode.workspace.getConfiguration('reAlize');
                        await cfg.update('proactiveChecks.enabled', enabled, vscode.ConfigurationTarget.Global);
                        // Restart proactive checks with new setting
                        startProactiveChecks(context, panel, debugService);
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

        // Start proactive checks when panel is open
        try { startProactiveChecks(context, panel, debugService); } catch (err) { logInfo(`proactive.start error: ${String(err)}`); }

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

    // Restart proactive checks if settings change
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
        try {
            if (!currentPanel) return;
            if (e.affectsConfiguration('reAlize.proactiveChecks.enabled') || e.affectsConfiguration('reAlize.proactiveChecks.intervalMs')) {
                startProactiveChecks(context, currentPanel, debugService);
            }
        } catch (err) { logInfo(`proactive.configChange error: ${String(err)}`); }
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
                    async onDidSendMessage(message) {
                        try {
                            if (message && message.type === 'event') {
                                const event = message.event;
                                if (event === 'stopped') {
                                    if (currentPanel) gatherAndSendDebugInfo();
                                    try {
                                        const cfg = vscode.workspace.getConfiguration('reAlize');
                                        const autoEnabled = cfg.get('debug.autoFollowBreakpoints.enabled', false);
                                        const promptOnBp = cfg.get('debug.promptOnBreakpoint', true);
                                        if (autoEnabled && activePlan && !autoFollowInProgress) {
                                            const now = Date.now();
                                            const minInterval = Math.max(500, Math.min(60000, Number(cfg.get('debug.autoFollowBreakpoints.minIntervalMs', 2000)) || 2000));
                                            if (now - lastAutoFollowAt >= minInterval) {
                                                autoFollowInProgress = true;
                                                lastAutoFollowAt = now;
                                                // Build fresh context and notify webview timeline
                                                const session = vscode.debug.activeDebugSession;
                                                const contextPayload = await debugService.buildDebugContext(session, activePlan.prompt, { consoleBuffer });
                                                activePlan.context = contextPayload;
                                                postWebviewEvent(currentPanel, 'contextSnapshot', { context: contextPayload });
                                                postWebviewEvent(currentPanel, 'timelineEvent', { kind: 'breakpoint-hit', when: new Date().toISOString(), details: { callStack: contextPayload.callStack?.slice(0,1) || [] } });
                                                // Prompt webview with breakpoint context (even when auto-follow is enabled)
                                                try { if (promptOnBp) { postWebviewEvent(currentPanel, 'breakpointPrompt', { context: contextPayload, autoFollowEnabled: true }); } } catch {}
                                                // Mark latest setBreakpoint step as succeeded (represent hit)
                                                try {
                                                    const top = Array.isArray(contextPayload.callStack) ? contextPayload.callStack[0] : undefined;
                                                    const locStr = top && top.source && top.source.path ? `${top.source.name || 'unknown'}:${top.line}` : '';
                                                    const idx = activePlan.steps ? [...activePlan.steps].reverse().findIndex(s => s && s.action && s.action.type === 'setBreakpoint' && s.status !== STEP_STATUS.success) : -1;
                                                    if (idx >= 0) {
                                                        const realIdx = activePlan.steps.length - 1 - idx;
                                                        const step = activePlan.steps[realIdx];
                                                        step.status = STEP_STATUS.success;
                                                        step.detail = `Breakpoint hit${locStr ? ' at ' + locStr : ''}.`;
                                                        postWebviewEvent(currentPanel, 'planStepUpdate', { stepId: step.id, status: step.status, detail: step.detail });
                                                    }
                                                } catch (e) { logInfo(`autoFollow.stepMap error: ${String(e)}`); }
                                                // Optionally ping AI for follow-up steps
                                                try {
                                                    const key = await getOrAskForKey(context);
                                                    if (key) {
                                                        const client = new OpenAIClient(key, (event, data) => logDebug(`openai.${event}`, data));
                                                        const followUp = await client.generatePlan(contextPayload);
                                                        if (followUp && followUp.steps) {
                                                            // Replace or append steps; keep existing statuses for executed ones
                                                            try {
                                                                activePlan.steps = (followUp.steps || []).map((s, idx) => ({ id: s.id || `step-${idx+1}`, label: s.label || s.title || s.name || s.id || `Step ${idx+1}`, status: STEP_STATUS.pending, detail: s.detail || '', action: s.action }));
                                                                postWebviewEvent(currentPanel, 'planReady', { plan: { id: activePlan.id, title: followUp.title || activePlan.title, summary: followUp.summary || activePlan.summary, explanation: followUp.explanation, steps: activePlan.steps.map(({ id, label, status, detail, action }) => ({ id, label, status, detail, action })) }, context: contextPayload, raw: typeof followUp.__raw === 'string' ? followUp.__raw : undefined });
                                                            } catch (e) { logInfo(`autoFollow.updatePlan error: ${String(e)}`); }
                                                        }
                                                    }
                                                } catch (e) { logInfo(`autoFollow.ai error: ${String(e)}`); }
                                                finally { autoFollowInProgress = false; }
                                            }
                                        }
                                        // If auto-follow is disabled, still prompt user with breakpoint context for manual follow-up
                                        if (!autoEnabled && promptOnBp && currentPanel) {
                                            try {
                                                const session = vscode.debug.activeDebugSession;
                                                const contextPayload = await debugService.buildDebugContext(session, activePlan?.prompt || 'Breakpoint hit', { consoleBuffer });
                                                postWebviewEvent(currentPanel, 'contextSnapshot', { context: contextPayload });
                                                postWebviewEvent(currentPanel, 'timelineEvent', { kind: 'breakpoint-hit', when: new Date().toISOString(), details: { callStack: contextPayload.callStack?.slice(0,1) || [] } });
                                                postWebviewEvent(currentPanel, 'breakpointPrompt', { context: contextPayload, autoFollowEnabled: false });
                                            } catch {}
                                        }
                                    } catch (err) { logInfo(`autoFollow error: ${String(err)}`); }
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

    // Command: Reset proactive backoff system
    context.subscriptions.push(vscode.commands.registerCommand('reAlize.resetProactiveBackoff', async () => {
        try {
            resetBackoffSystem();
            vscode.window.showInformationMessage('Proactive backoff system reset. Next check will use base interval.');
            logDebug('resetProactiveBackoff.manual');
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to reset backoff system: ${String(error?.message || error)}`);
        }
    }));

    context.subscriptions.push(vscode.debug.onDidChangeBreakpoints(() => {
        try { if (currentPanel) { /* reserved for future UI updates */ } } catch {}
    }));

    /**
     * Start or restart proactive background checks.
     */
    function startProactiveChecks(ctx, panel, debugSvc) {
        try {
            const cfg = vscode.workspace.getConfiguration('reAlize');
            const enabled = cfg.get('proactiveChecks.enabled', true);
            const intervalMs = Math.max(5000, Math.min(600000, Number(cfg.get('proactiveChecks.intervalMs', 15000)) || 15000));
            // Cancel any existing engine and timers
            proactiveEngineId++;
            if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = undefined; }
            if (proactiveEditDisposable) { try { proactiveEditDisposable.dispose(); } catch {} proactiveEditDisposable = undefined; }
            if (!enabled) {
                logDebug('proactive.disabled');
                return;
            }
            logDebug('proactive.enabled', { intervalMs });
            lastProactiveOpenAiAt = 0;
            try {
            // Reset Fibonacci backoff on meaningful source changes only
            proactiveEditDisposable = vscode.workspace.onDidChangeTextDocument((e) => {
                try { if (shouldResetBackoffForChange(e)) resetBackoffSystem(); } catch {}
            });
                context.subscriptions.push(proactiveEditDisposable);
            } catch {}
            // Reset failure counter when restarting
            consecutiveApiFailures = 0;
            // Load backoff configuration
            const similarityThreshold = Math.max(0.1, Math.min(1.0, Number(cfg.get('proactiveChecks.similarityThreshold', 0.7)) || 0.7));
            const cfgMaxBackoffLevel = Math.max(1, Math.min(15, Number(cfg.get('proactiveChecks.maxBackoffLevel', 10)) || 10));
            const maxBackoffLevel = Math.min(cfgMaxBackoffLevel, Math.max(1, issueSimilarityTracker.fibonacciSequence.length - 1));
            const resetThresholdMs = Math.max(60000, Math.min(3600000, Number(cfg.get('proactiveChecks.resetThresholdMs', 300000)) || 300000));
            
            // Update tracker with configuration
            issueSimilarityTracker.similarityThreshold = similarityThreshold;
            issueSimilarityTracker.maxBackoffLevel = maxBackoffLevel;
            issueSimilarityTracker.resetThresholdMs = resetThresholdMs;
            issueSimilarityTracker.baseIntervalMs = intervalMs;
            
            // Reset backoff system when restarting proactive mode
            resetBackoffSystem();
            
            logDebug('proactive.config', {
                intervalMs,
                similarityThreshold,
                maxBackoffLevel,
                resetThresholdMs
            });

            const myEngineId = proactiveEngineId;
            const tick = async () => {
                try {
                    if (!panel) return;
                    if (myEngineId !== proactiveEngineId) return; // stale engine
                    
                    // Pause proactive checks during manual plan generation
                    if (isManualPlanGenerating) {
                        logDebug('proactive.pausedForManualPlan');
                        return;
                    }
                    
                    // Guard against too many consecutive failures
                    if (consecutiveApiFailures >= 5) {
                        logInfo('Proactive checks disabled due to consecutive API failures');
                        if (proactiveTimer) {
                            clearTimeout(proactiveTimer);
                            proactiveTimer = undefined;
                        }
                        return;
                    }
                    
                    const proactiveContext = await debugSvc.buildProactiveContext();
                    if (!proactiveContext || !Array.isArray(proactiveContext.openEditors) || proactiveContext.openEditors.length === 0) {
                        return; // nothing to analyze
                    }
                    // Fetch API key without prompting to avoid interrupting the user
                    const key = await ctx.secrets.get('openaiApiKey');
                    if (!key) {
                        if (!postedApiKeyNotice) {
                            postWebviewEvent(panel, 'proactiveInsights', {
                                title: 'Proactive checks paused',
                                summary: 'Set your OpenAI API key to enable proactive suggestions.',
                                insights: [
                                    { id: 'api-key-missing', severity: 'info', message: 'OpenAI API key is not set. Use "reAlize: Update OpenAI API Key".', hint: 'Run the command from the Command Palette to enable proactive insights.' }
                                ]
                            });
                            postedApiKeyNotice = true;
                        }
                        return;
                    }

                    const now = Date.now();
                    if (now - lastProactiveOpenAiAt < 30000) {
                        logDebug('proactive.cooldownActive', { remainingMs: 30000 - (now - lastProactiveOpenAiAt) });
                        scheduleNextProactiveCheck(ctx, panel, debugSvc);
                        return;
                    }
                    const client = new OpenAIClient(key, (event, data) => logDebug(`openai.${event}`, data));
                    try { vscode.window.showInformationMessage('reAlize Proactive Mode: Sending background request to OpenAI…'); } catch {}
                    lastProactiveOpenAiAt = now;
                    const result = await client.generateProactiveInsights(proactiveContext);
                    
                    // Reset failure counter on successful API call
                    consecutiveApiFailures = 0;
                    
                    // Enhanced similarity detection with Fibonacci backoff
                    if (Array.isArray(result.insights) && result.insights.length > 0) {
                        let isSimilar = false;
                        let maxSimilarity = 0;
                        
                        // Check similarity against recent insights
                        for (const prev of lastProactiveInsights) {
                            if (Array.isArray(prev.insights)) {
                                const similarity = calculateInsightSimilarity(prev.insights, result.insights);
                                maxSimilarity = Math.max(maxSimilarity, similarity);
                                if (similarity > issueSimilarityTracker.similarityThreshold) {
                                    isSimilar = true;
                                    break;
                                }
                            }
                        }
                        
                        // Update backoff level based on similarity
                        updateBackoffLevel(isSimilar);
                        
                        if (isSimilar) {
                            logDebug('proactive.similarDetected', { 
                                insightsCount: result.insights.length, 
                                maxSimilarity: Math.round(maxSimilarity * 100) + '%',
                                backoffLevel: issueSimilarityTracker.currentBackoffLevel,
                                nextIntervalMs: getCurrentBackoffInterval()
                            });
                            
                            // Schedule next check with backoff interval
                            scheduleNextProactiveCheck(ctx, panel, debugSvc);
                            return; // Skip similar insights
                        }
                        
                        // Store this insight set for future comparison (keep last 3)
                        lastProactiveInsights.push({
                            insights: result.insights,
                            timestamp: Date.now()
                        });
                        if (lastProactiveInsights.length > 3) {
                            lastProactiveInsights = lastProactiveInsights.slice(-3);
                        }
                        
                        postWebviewEvent(panel, 'proactiveInsights', {
                            title: result.title,
                            summary: result.summary,
                            insights: result.insights,
                            timestamp: proactiveContext.timestamp,
                            backoffInfo: {
                                level: issueSimilarityTracker.currentBackoffLevel,
                                nextIntervalMs: getCurrentBackoffInterval(),
                                consecutiveSimilar: issueSimilarityTracker.consecutiveSimilarIssues
                            }
                        });
                        
                        // Reset backoff on new/different insights
                        if (issueSimilarityTracker.currentBackoffLevel > 0) {
                            logDebug('backoff.resetOnNewInsights', { 
                                previousLevel: issueSimilarityTracker.currentBackoffLevel 
                            });
                            issueSimilarityTracker.currentBackoffLevel = 0;
                            issueSimilarityTracker.consecutiveSimilarIssues = 0;
                        }
                    } else {
                        // No insights returned: treat as "no issues" signal and increase Fibonacci backoff
                        updateBackoffLevel(true);
                    }
                } catch (err) {
                    consecutiveApiFailures++;
                    logInfo(`proactive.tick error (${consecutiveApiFailures}/5): ${String(err)}`);
                }
            };

            // Run immediately once and then use dynamic scheduling
            // no-op: reserved for future UI indicators
            void tick();
            // Schedule next check with current backoff interval (starts at base interval)
            scheduleNextProactiveCheck(ctx, panel, debugSvc);
        } catch (error) {
            logInfo(`startProactiveChecks error: ${String(error)}`);
        }
    }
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