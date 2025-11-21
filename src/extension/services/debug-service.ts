import * as vscode from 'vscode';
import * as path from 'path';
import { truncate, getRelativePath } from '../utils/path-utils';

interface Dependencies {
    logInfo?: (msg: string) => void;
    logDebug?: (msg: string, details?: any) => void;
    filterGlobalVariablesArray?: (vars: any[], scopeName?: string) => any[];
}

export class DebugService {
    private logInfo: (msg: string) => void;
    private logDebug: (msg: string, details?: any) => void;
    private filterGlobalVariablesArray: (vars: any[], scopeName?: string) => any[];

    constructor(deps?: Dependencies) {
        this.logInfo = deps?.logInfo || (() => {});
        this.logDebug = deps?.logDebug || (() => {});
        this.filterGlobalVariablesArray = deps?.filterGlobalVariablesArray || ((vars) => vars);
    }

    async getFirstFrameContext(session: vscode.DebugSession, options?: { attemptPause?: boolean; maxPollMs?: number }) {
        const { attemptPause = true, maxPollMs = 1000 } = options || {};
        try {
            this.logDebug('getFirstFrameContext.begin', { attemptPause, maxPollMs, hasSession: !!session });
            const threads = await session.customRequest('threads');
            if (!threads || !Array.isArray(threads.threads) || threads.threads.length === 0) {
                this.logInfo('No threads found in active session.');
                return null;
            }

            for (const thread of threads.threads) {
                try {
                    const stackTrace = await session.customRequest('stackTrace', { threadId: thread.id, startFrame: 0, levels: 20 });
                    if (stackTrace && Array.isArray(stackTrace.stackFrames) && stackTrace.stackFrames.length > 0) {
                        this.logInfo(`Found ${stackTrace.stackFrames.length} frames on thread ${thread.id} without pausing.`);
                        return { thread, stackTrace };
                    }
                } catch {}
            }

            if (!attemptPause) {
                this.logInfo('No frames available and attemptPause=false.');
                return null;
            }

            this.logDebug('getFirstFrameContext.pausingThreads', { threads: threads.threads.length });
            for (const thread of threads.threads) {
                try { await session.customRequest('pause', { threadId: thread.id }); } catch {}
            }

            const start = Date.now();
            while (Date.now() - start < maxPollMs) {
                for (const thread of threads.threads) {
                    try {
                        const stackTrace = await session.customRequest('stackTrace', { threadId: thread.id, startFrame: 0, levels: 20 });
                        if (stackTrace && Array.isArray(stackTrace.stackFrames) && stackTrace.stackFrames.length > 0) {
                            this.logInfo(`Found ${stackTrace.stackFrames.length} frames on thread ${thread.id} after pause.`);
                            return { thread, stackTrace };
                        }
                    } catch {}
                }
                await new Promise(r => setTimeout(r, 100));
            }

            this.logInfo('No frames available after pause and polling.');
            return null;
        } catch (error) {
            this.logInfo(`getFirstFrameContext error: ${String(error)}`);
            return null;
        }
    }

    async collectDebugInfo(session?: vscode.DebugSession, options?: { includeAllVariables?: boolean }) {
        const { includeAllVariables = false } = options || {};
        const start = Date.now();
        this.logDebug('collectDebugInfo.begin', { includeAllVariables, hasSession: !!session });
        if (!session) {
            this.logInfo('collectDebugInfo called with no active session.');
            return null;
        }

        try {
            const ctx = await this.getFirstFrameContext(session, { attemptPause: true, maxPollMs: includeAllVariables ? 1200 : 600 });
            const rawStackFrames = ctx?.stackTrace?.stackFrames ?? [];
            if (!ctx) {
                this.logInfo('No frame context available (likely not paused).');
                return { callStack: [], variables: [], rawStackFrames: [] };
            }

            const callStack = rawStackFrames.map((frame: any) => ({
                id: frame.id,
                name: frame.name,
                line: frame.line,
                column: frame.column,
                source: frame.source && frame.source.path ? {
                    path: frame.source.path,
                    name: frame.source.name || path.basename(frame.source.path)
                } : {
                    path: frame.source?.path || null,
                    name: frame.source?.name || 'unknown'
                }
            }));

            const variables: any[] = [];
            if (includeAllVariables) {
                for (const frame of rawStackFrames) {
                    const frameInfo: { frame: string, variables: any[] } = { frame: frame.name, variables: [] };
                    try {
                        const scopes = await session.customRequest('scopes', { frameId: frame.id });
                        for (const scope of scopes.scopes) {
                            try {
                                const variableDetails = await session.customRequest('variables', { variablesReference: scope.variablesReference });
                                const filteredVars = this.filterGlobalVariablesArray(variableDetails.variables, scope.name);
                                frameInfo.variables.push({
                                    scope: scope.name,
                                    variables: filteredVars.map(v => ({ name: v.name, value: v.value, type: v.type, variablesReference: v.variablesReference }))
                                });
                            } catch {}
                        }
                    } catch {}
                    variables.push(frameInfo);
                }
            } else {
                const firstFrame = rawStackFrames[0];
                if (firstFrame) {
                    try {
                        const scopes = await session.customRequest('scopes', { frameId: firstFrame.id });
                        for (const scope of scopes.scopes) {
                            try {
                                const variableDetails = await session.customRequest('variables', { variablesReference: scope.variablesReference });
                                const filteredVars = this.filterGlobalVariablesArray(variableDetails.variables, scope.name);
                                variables.push({
                                    scope: scope.name,
                                    variables: filteredVars.map(v => ({ name: v.name, value: v.value }))
                                });
                            } catch {}
                        }
                    } catch {}
                }
            }

            return { callStack, variables, rawStackFrames };
        } catch (error) {
            this.logInfo(`collectDebugInfo error: ${String(error)}`);
            return { callStack: [], variables: [], rawStackFrames: [] };
        } finally {
            this.logDebug('collectDebugInfo.end', { durationMs: Date.now() - start });
        }
    }

    getBreakpointsSnapshot() {
        const list = [];
        for (const bp of vscode.debug.breakpoints) {
            if (bp instanceof vscode.SourceBreakpoint) {
                const loc = bp.location;
                const uri = loc?.uri;
                const file = uri?.fsPath ? getRelativePath(uri.fsPath) : 'unknown';
                list.push({
                    type: 'source',
                    enabled: bp.enabled,
                    file,
                    line: loc.range.start.line + 1,
                    column: loc.range.start.character + 1,
                    condition: bp.condition || '',
                    hitCondition: bp.hitCondition || '',
                    logMessage: bp.logMessage || ''
                });
            } else if (bp instanceof vscode.FunctionBreakpoint) {
                list.push({
                    type: 'function',
                    enabled: bp.enabled,
                    functionName: bp.functionName,
                    condition: bp.condition || '',
                    hitCondition: bp.hitCondition || '',
                    logMessage: bp.logMessage || ''
                });
            } else {
                list.push({ type: 'unknown', enabled: bp.enabled });
            }
        }
        return list;
    }

    getConsoleSnapshot(buffer: string[], limit = 300) {
        if (!Array.isArray(buffer)) return [];
        return buffer.slice(-limit);
    }

    getWorkspaceSnapshot() {
        const folders = vscode.workspace.workspaceFolders || [];
        return {
            folders: folders.map(folder => ({
                name: folder.name,
                path: folder.uri.fsPath
            })),
            activeDocument: vscode.window.activeTextEditor?.document?.uri?.fsPath || null
        };
    }

    getOpenEditorsSnapshot() {
        return vscode.window.visibleTextEditors.map(editor => {
            const doc = editor.document;
            const selection = editor.selection;
            const selectedText = selection && !selection.isEmpty ? doc.getText(selection) : '';
            return {
                file: doc.uri.scheme === 'file' ? getRelativePath(doc.uri.fsPath) : doc.uri.toString(true),
                language: doc.languageId,
                isDirty: doc.isDirty,
                selection: {
                    start: { line: selection.start.line + 1, character: selection.start.character + 1 },
                    end: { line: selection.end.line + 1, character: selection.end.character + 1 }
                },
                selectedText: truncate(selectedText, 2000),
                preview: truncate(doc.getText(new vscode.Range(0, 0, Math.min(doc.lineCount, 200), 0)), 4000)
            };
        });
    }

    async gatherRelevantSources(rawStackFrames: any[]) {
        this.logDebug('gatherRelevantSources.begin', { frames: rawStackFrames?.length || 0 });
        const snippets = [];
        const seen = new Set();

        for (const frame of rawStackFrames) {
            const sourcePath = frame?.source?.path;
            if (!sourcePath || seen.has(sourcePath)) continue;
            seen.add(sourcePath);
            const uri = vscode.Uri.file(sourcePath);
            const snippet = await this.readSnippet(uri, frame.line);
            if (snippet) {
                snippets.push({
                    file: getRelativePath(uri.fsPath),
                    focusLine: frame.line,
                    snippet
                });
            }
        }

        if (snippets.length === 0) {
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                this.logDebug('gatherRelevantSources.usingActiveEditor');
                snippets.push({
                    file: editor.document.uri.scheme === 'file' ? getRelativePath(editor.document.uri.fsPath) : editor.document.uri.toString(true),
                    focusLine: editor.selection.active.line + 1,
                    snippet: this.extractSnippetFromDocument(editor.document, editor.selection.active.line + 1)
                });
            }
        }

        this.logDebug('gatherRelevantSources.end', { snippets: snippets.length });
        return snippets;
    }

    async readSnippet(uri: vscode.Uri, centerLine: number, radius = 20) {
        try {
            const document = await vscode.workspace.openTextDocument(uri);
            return this.extractSnippetFromDocument(document, centerLine, radius);
        } catch (error) {
            this.logInfo(`Failed to read snippet for ${uri.fsPath}: ${String(error)}`);
            return null;
        }
    }

    extractSnippetFromDocument(document: vscode.TextDocument, centerLine: number, radius = 20) {
        try {
            const lineIndex = Math.max(0, (centerLine || 1) - 1);
            const start = Math.max(0, lineIndex - radius);
            const end = Math.min(document.lineCount, lineIndex + radius);
            const lines = [];
            for (let i = start; i < end; i++) {
                const text = document.lineAt(i).text;
                lines.push(`${i + 1}: ${text}`);
            }
            return lines.join('\n');
        } catch (error) {
            this.logInfo(`extractSnippetFromDocument error: ${String(error)}`);
            return '';
        }
    }

    async buildDebugContext(session: vscode.DebugSession, promptText: string, options: { consoleBuffer: string[] }) {
        const { consoleBuffer } = options || {};
        const started = Date.now();
        this.logDebug('buildDebugContext.begin', { hasSession: !!session, promptLength: promptText?.length || 0 });
        const debugInfo = session ? await this.collectDebugInfo(session, { includeAllVariables: true }) : { callStack: [], variables: [], rawStackFrames: [] };
        const relevantSources = await this.gatherRelevantSources(debugInfo?.rawStackFrames || []);

        const payload = {
            prompt: promptText,
            timestamp: new Date().toISOString(),
            workspace: this.getWorkspaceSnapshot(),
            callStack: debugInfo?.callStack,
            scopes: debugInfo?.variables,
            breakpoints: this.getBreakpointsSnapshot(),
            consoleOutput: this.getConsoleSnapshot(consoleBuffer, 300),
            openEditors: this.getOpenEditorsSnapshot(),
            relevantSources
        };
        this.logDebug('buildDebugContext.end', {
            durationMs: Date.now() - started,
            callStack: payload.callStack?.length || 0,
            scopes: payload.scopes?.length || 0,
            relevantSources: payload.relevantSources?.length || 0
        });
        return payload;
    }

    /**
     * Build a lightweight, code-only context for proactive background checks.
     * Does NOT query any debug session or runtime variables.
     */
    async buildProactiveContext() {
        const started = Date.now();
        this.logDebug('buildProactiveContext.begin');
        try {
            const editors = vscode.window.visibleTextEditors || [];
            const files = [];
            for (const editor of editors) {
                try {
                    const doc = editor.document;
                    const isFile = doc?.uri?.scheme === 'file';
                    const fsPath = isFile ? doc.uri.fsPath : (doc?.uri ? doc.uri.toString(true) : 'untitled');
                    const filePath = isFile ? getRelativePath(fsPath) : fsPath;
                    const fullText = doc.getText();
                    const maxChars = 20000;
                    const textPreview = fullText.length > maxChars ? `${fullText.slice(0, maxChars)}\n/* ...truncated ${fullText.length - maxChars} chars ... */` : fullText;
                    files.push({
                        file: filePath,
                        language: doc.languageId,
                        isDirty: !!doc.isDirty,
                        selection: {
                            start: { line: editor.selection.start.line + 1, character: editor.selection.start.character + 1 },
                            end: { line: editor.selection.end.line + 1, character: editor.selection.end.character + 1 }
                        },
                        text: textPreview
                    });
                } catch (err) {
                    this.logInfo(`buildProactiveContext.editorError: ${String(err)}`);
                }
            }

            const payload = {
                timestamp: new Date().toISOString(),
                workspace: this.getWorkspaceSnapshot(),
                openEditors: files
            };
            this.logDebug('buildProactiveContext.end', { durationMs: Date.now() - started, editors: files.length });
            return payload;
        } catch (error) {
            this.logInfo(`buildProactiveContext error: ${String(error)}`);
            return { timestamp: new Date().toISOString(), workspace: this.getWorkspaceSnapshot(), openEditors: [] };
        }
    }
}
