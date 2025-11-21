import * as vscode from 'vscode';
import { DebugService } from '../services/debug-service';
import { OpenAIClient } from '../ai';

interface MessageHandlerDeps {
    debugService: DebugService;
    postWebviewEvent: (target: any, type: string, payload: any) => boolean;
    WEBVIEW_COMMAND_WHITELIST: Set<string>;
    STEP_STATUS: Record<string, string>;
    executePlanStep: (step: any) => Promise<any>;
    getOrAskForKey: (ctx: vscode.ExtensionContext) => Promise<string | undefined>;
    OpenAIClient: typeof OpenAIClient;
    logDebug: (msg: string, details?: any) => void;
    logInfo: (msg: string) => void;
}

export class MessageHandler {
    private debugService: DebugService;
    private postWebviewEvent: (target: any, type: string, payload: any) => boolean;
    private WEBVIEW_COMMAND_WHITELIST: Set<string>;
    private STEP_STATUS: Record<string, string>;
    private executePlanStep: (step: any) => Promise<any>;
    private getOrAskForKey: (ctx: vscode.ExtensionContext) => Promise<string | undefined>;
    private OpenAIClientType: typeof OpenAIClient;
    private logDebug: (msg: string, details?: any) => void;
    private logInfo: (msg: string) => void;
    private activePlan: any;

    constructor(deps: MessageHandlerDeps) {
        this.debugService = deps.debugService;
        this.postWebviewEvent = deps.postWebviewEvent;
        this.WEBVIEW_COMMAND_WHITELIST = deps.WEBVIEW_COMMAND_WHITELIST;
        this.STEP_STATUS = deps.STEP_STATUS;
        this.executePlanStep = deps.executePlanStep;
        this.getOrAskForKey = deps.getOrAskForKey;
        this.OpenAIClientType = deps.OpenAIClient;
        this.logDebug = deps.logDebug;
        this.logInfo = deps.logInfo;
        this.activePlan = undefined;
    }

    async handle(message: any, panel: vscode.WebviewPanel, context: vscode.ExtensionContext, consoleBufferRef: string[]) {
        if (!message || typeof message !== 'object') return;

        this.logDebug('webview.messageReceived', { type: message.type, command: message.command, request: message.request });
        if (typeof message.command === 'string') {
            if (this.WEBVIEW_COMMAND_WHITELIST.has(message.command)) {
                await vscode.commands.executeCommand(message.command, ...(Array.isArray(message.arguments) ? message.arguments : []));
                return true;
            }
            this.logInfo(`Ignoring unsupported webview command: ${message.command}`);
            return false;
        }

        switch (message.request) {
            case 'debugInfo':
                await this._pushDebugInfo(panel);
                return true;
            case 'breakpoints':
                this._pushBreakpoints(panel);
                return true;
            case 'console':
                this._pushConsole(panel, consoleBufferRef);
                return true;
            case 'startPlan':
                await this._startPlanFlow(message, panel, context, consoleBufferRef);
                return true;
            case 'followupPlan':
                await this._followupPlan(message, panel, context, consoleBufferRef);
                return true;
            case 'executeStep':
                await this._executeStep(message, panel, consoleBufferRef);
                return true;
            case 'refreshContext':
                await this._refreshContext(message, panel, consoleBufferRef);
                return true;
            case 'ready':
                await this._ready(panel);
                return true;
            case 'getProactiveState':
            case 'toggleProactive':
                // Handled in main extension file if needed, or here if we move logic.
                // For now let's assume logic is in extension.ts, but we return false here to let it fall through if not handled.
                // Wait, looking at extension.js, it handles these.
                // But current architecture delegates to MessageHandler first.
                // If handle returns false, extension.ts might not pick it up if the listener is set up to call handle and return.
                // Let's check extension.js original logic.
                // original: handled = await messageHandler.handle(...); if(handled) return; ... switch(message.request) ...
                // So if we return false, extension.ts handles it.
                return false;
            default:
                return false;
        }
    }

    async _pushDebugInfo(panel: vscode.WebviewPanel) {
        const session = vscode.debug.activeDebugSession;
        if (!session) {
            this.postWebviewEvent(panel, 'updateDebugInfo', { callStack: [], variables: [] });
            return;
        }
        const result = await this.debugService.collectDebugInfo(session, { includeAllVariables: false });
        const callStack = result?.callStack || [];
        const variables = result?.variables || [];
        this.postWebviewEvent(panel, 'updateDebugInfo', { callStack, variables });
    }

    _pushBreakpoints(panel: vscode.WebviewPanel) {
        const snapshot = this.debugService.getBreakpointsSnapshot();
        this.postWebviewEvent(panel, 'updateBreakpoints', { breakpoints: snapshot });
    }

    _pushConsole(panel: vscode.WebviewPanel, consoleBuffer: string[]) {
        const lines = this.debugService.getConsoleSnapshot(consoleBuffer);
        this.postWebviewEvent(panel, 'updateConsole', { lines });
    }


    async _startPlanFlow(message: any, panel: vscode.WebviewPanel, context: vscode.ExtensionContext, consoleBuffer: string[]) {
        const promptText = typeof message.prompt === 'string' ? message.prompt.trim() : '';
        const requestId = Date.now().toString();
        if (!promptText) {
            this.postWebviewEvent(panel, 'planError', { message: 'Describe what you need help with first.' });
            vscode.window.showWarningMessage('Please describe the issue before asking the AI.');
            return;
        }
        const session = vscode.debug.activeDebugSession;
        const apiKey = await this.getOrAskForKey(context);
        if (!apiKey) {
            this.postWebviewEvent(panel, 'planError', { message: 'OpenAI API key is required.' });
            return;
        }
        this.postWebviewEvent(panel, 'planLoading', { prompt: promptText });
        // @ts-ignore
        const contextPayload = await this.debugService.buildDebugContext(session, promptText, { consoleBuffer });
        const client = new this.OpenAIClientType(apiKey, (event: string, data: any) => {
            const payload = data && typeof data === 'object' ? { requestId, ...data } : { requestId };
            this.logDebug(`openai.${event}`, payload);
        });
        let planResponse;
        try {
            try { vscode.window.showInformationMessage('reAlize: Sending plan request to reAlize...'); } catch {}
            planResponse = await client.generatePlan(contextPayload);
        } catch (error) {
            const errorMessage = String((error as any)?.message || error);
            this.logInfo(`Failed to generate plan: ${errorMessage}`);
            this.logDebug('startPlan.error', { requestId, error: errorMessage });
            planResponse = this._buildFallbackPlan();
        }
        // Guard against unexpected null/undefined planResponse from client
        if (!planResponse || typeof planResponse !== 'object') {
            planResponse = this._buildFallbackPlan();
        }
        const mappedSteps = Array.isArray(planResponse?.steps)
            ? planResponse.steps.map((step: any, index: number) => {
                const isStringStep = typeof step === 'string';
                const id = (step && step.id) || `step-${index + 1}`;
                const label = (step && (step.label || step.title || step.name || step.summary || step.description))
                    || (isStringStep ? step : `Step ${index + 1}`);
                const detail = (step && (step.detail || step.description || step.message)) || '';
                const action = (step && step.action) || undefined;
                return { id, label, status: this.STEP_STATUS.pending, detail, action };
            })
            : [];

        this.activePlan = {
            id: requestId,
            prompt: promptText,
            context: contextPayload,
            steps: mappedSteps,
            summary: planResponse?.summary || '',
            title: planResponse?.title || 'AI Debug Plan'
        };
        this.postWebviewEvent(panel, 'planReady', {
            plan: {
                id: this.activePlan.id,
                title: this.activePlan.title,
                summary: this.activePlan.summary,
                explanation: planResponse && typeof planResponse.explanation === 'string' ? planResponse.explanation : '',
                steps: this.activePlan.steps.map(({ id, label, status, detail, action }: any) => ({ id, label, status, detail, action }))
            },
            context: contextPayload,
            raw: planResponse && typeof (planResponse as any).__raw === 'string' ? (planResponse as any).__raw : undefined
        });
    }

    async _executeStep(message: any, panel: vscode.WebviewPanel, consoleBuffer: string[]) {
        if (!this.activePlan) {
            this.postWebviewEvent(panel, 'planError', { message: 'No active plan.' });
            return;
        }
        const stepId = message.stepId;
        const step = this.activePlan.steps.find((s: any) => s.id === stepId);
        if (!step) {
            this.postWebviewEvent(panel, 'planError', { message: 'Step not found.' });
            return;
        }
        step.status = this.STEP_STATUS.running;
        this.postWebviewEvent(panel, 'planStepUpdate', { stepId: step.id, status: step.status });
        const result = await this.executePlanStep(step);
        step.status = result.status;
        step.detail = result.detail;
        this.postWebviewEvent(panel, 'planStepUpdate', { stepId: step.id, status: step.status, detail: step.detail });
        if (result.status === this.STEP_STATUS.success || result.status === this.STEP_STATUS.failed) {
            const session = vscode.debug.activeDebugSession;
            // @ts-ignore
            const contextPayload = await this.debugService.buildDebugContext(session, this.activePlan.prompt, { consoleBuffer });
            this.activePlan.context = contextPayload;
            this.postWebviewEvent(panel, 'contextSnapshot', { context: contextPayload });
        }
    }

    async _refreshContext(message: any, panel: vscode.WebviewPanel, consoleBuffer: string[]) {
        const session = vscode.debug.activeDebugSession;
        // @ts-ignore
        const contextPayload = await this.debugService.buildDebugContext(session, typeof message.prompt === 'string' ? message.prompt : '', { consoleBuffer });
        if (this.activePlan) {
            this.activePlan.context = contextPayload;
        }
        this.postWebviewEvent(panel, 'contextSnapshot', { context: contextPayload });
    }

    async _followupPlan(message: any, panel: vscode.WebviewPanel, context: vscode.ExtensionContext, consoleBuffer: string[]) {
        const session = vscode.debug.activeDebugSession;
        const apiKey = await this.getOrAskForKey(context);
        if (!apiKey) {
            this.postWebviewEvent(panel, 'planError', { message: 'OpenAI API key is required.' });
            return;
        }
        const promptText = typeof message.prompt === 'string' ? message.prompt.trim() : (this.activePlan?.prompt || 'Follow-up after breakpoint hit');
        this.postWebviewEvent(panel, 'planLoading', { prompt: promptText });
        // @ts-ignore
        const contextPayload = await this.debugService.buildDebugContext(session, promptText, { consoleBuffer });
        const client = new this.OpenAIClientType(apiKey, (event: string, data: any) => this.logDebug(`openai.${event}`, data));
        let planResponse;
        try {
            planResponse = await client.generatePlan(contextPayload);
        } catch (error) {
            const errorMessage = String((error as any)?.message || error);
            this.logInfo(`Failed to generate follow-up plan: ${errorMessage}`);
            planResponse = this._buildFallbackPlan();
        }
        const mappedSteps = Array.isArray(planResponse?.steps)
            ? planResponse.steps.map((step: any, index: number) => {
                const isStringStep = typeof step === 'string';
                const id = (step && step.id) || `step-${index + 1}`;
                const label = (step && (step.label || step.title || step.name || step.summary || step.description))
                    || (isStringStep ? step : `Step ${index + 1}`);
                const detail = (step && (step.detail || step.description || step.message)) || '';
                const action = (step && step.action) || undefined;
                return { id, label, status: this.STEP_STATUS.pending, detail, action };
            })
            : [];

        this.activePlan = {
            id: Date.now().toString(),
            prompt: promptText,
            context: contextPayload,
            steps: mappedSteps,
            summary: planResponse?.summary || '',
            title: planResponse?.title || 'AI Debug Follow-up'
        };
        this.postWebviewEvent(panel, 'planReady', {
            plan: {
                id: this.activePlan.id,
                title: this.activePlan.title,
                summary: this.activePlan.summary,
                explanation: planResponse && typeof planResponse.explanation === 'string' ? planResponse.explanation : '',
                steps: this.activePlan.steps.map(({ id, label, status, detail, action }: any) => ({ id, label, status, detail, action }))
            },
            context: contextPayload,
            raw: planResponse && typeof (planResponse as any).__raw === 'string' ? (planResponse as any).__raw : undefined
        });
    }

    async _ready(panel: vscode.WebviewPanel) {
        this.postWebviewEvent(panel, 'updateButtons', { isDebugging: !!vscode.debug.activeDebugSession });
        this._pushBreakpoints(panel);
        this._pushConsole(panel, []);
        await this._pushDebugInfo(panel);
    }

    _buildFallbackPlan() {
        // Keep user-facing text clean and avoid exposing low-level error details
        const steps = [
            {
                id: 'step-1',
                label: 'Review captured debug context',
                detail: 'Open the Context tab to view the current call stack, scopes, breakpoints, and console output.',
                action: { type: 'comment', message: 'Use the captured context to orient yourself.' }
            },
            {
                id: 'step-2',
                label: 'Pause or step through the program',
                detail: 'Use the debugger controls in the toolbar to pause, step, or continue execution as needed.',
                action: { type: 'pause' }
            },
            {
                id: 'step-3',
                label: 'Capture notes manually',
                detail: 'Document observations and any hypotheses while analyzing the issue.',
                action: { type: 'comment', message: 'Record insights and questions to guide next steps.' }
            }
        ];
        return {
            title: 'Manual Debug Checklist',
            summary: 'Automatic plan not available. Use this quick checklist to proceed.',
            steps
        };
    }
}
