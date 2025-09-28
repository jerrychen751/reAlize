const vscode = require('vscode');

class MessageHandler {
    constructor({ debugService, postWebviewEvent, WEBVIEW_COMMAND_WHITELIST, STEP_STATUS, executePlanStep, getOrAskForKey, OpenAIClient, logDebug, logInfo }) {
        this.debugService = debugService;
        this.postWebviewEvent = postWebviewEvent;
        this.WEBVIEW_COMMAND_WHITELIST = WEBVIEW_COMMAND_WHITELIST;
        this.STEP_STATUS = STEP_STATUS;
        this.executePlanStep = executePlanStep;
        this.getOrAskForKey = getOrAskForKey;
        this.OpenAIClient = OpenAIClient;
        this.logDebug = logDebug;
        this.logInfo = logInfo;
        this.activePlan = undefined;
    }

    async handle(message, panel, context, consoleBufferRef) {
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
                this._pushConsole(panel, consoleBufferRef.current);
                return true;
            case 'setBreakpoint':
                await this._setBreakpointAtCursor();
                this._pushBreakpoints(panel);
                return true;
            case 'startPlan':
                await this._startPlanFlow(message, panel, context, consoleBufferRef.current);
                return true;
            case 'executeStep':
                await this._executeStep(message, panel, consoleBufferRef.current);
                return true;
            case 'refreshContext':
                await this._refreshContext(message, panel, consoleBufferRef.current);
                return true;
            case 'ready':
                await this._ready(panel);
                return true;
            default:
                return false;
        }
    }

    async _pushDebugInfo(panel) {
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

    _pushBreakpoints(panel) {
        const snapshot = this.debugService.getBreakpointsSnapshot();
        this.postWebviewEvent(panel, 'updateBreakpoints', { breakpoints: snapshot });
    }

    _pushConsole(panel, consoleBuffer) {
        const lines = this.debugService.getConsoleSnapshot(consoleBuffer);
        this.postWebviewEvent(panel, 'updateConsole', { lines });
    }

    async _setBreakpointAtCursor() {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            vscode.window.showInformationMessage('No active editor to set a breakpoint.');
            return;
        }
        const uri = editor.document.uri;
        const line = editor.selection.active.line;
        const bp = new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line, 0)), true);
        vscode.debug.addBreakpoints([bp]);
    }

    async _startPlanFlow(message, panel, context, consoleBuffer) {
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
        const contextPayload = await this.debugService.buildDebugContext(session, promptText, { consoleBuffer });
        const client = new this.OpenAIClient(apiKey, (event, data) => {
            const payload = data && typeof data === 'object' ? { requestId, ...data } : { requestId };
            this.logDebug(`openai.${event}`, payload);
        });
        let planResponse;
        try {
            try { vscode.window.showInformationMessage('reAlize: Sending plan request to reAlize...'); } catch {}
            planResponse = await client.generatePlan(contextPayload);
        } catch (error) {
            const errorMessage = String(error?.message || error);
            this.logInfo(`Failed to generate plan: ${errorMessage}`);
            this.logDebug('startPlan.error', { requestId, error: errorMessage });
            planResponse = this._buildFallbackPlan(promptText, contextPayload, errorMessage);
        }
        // Guard against unexpected null/undefined planResponse from client
        if (!planResponse || typeof planResponse !== 'object') {
            planResponse = this._buildFallbackPlan(promptText, contextPayload, 'no plan returned');
        }
        const mappedSteps = Array.isArray(planResponse?.steps)
            ? planResponse.steps.map((step, index) => {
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
                steps: this.activePlan.steps.map(({ id, label, status, detail, action }) => ({ id, label, status, detail, action }))
            },
            context: contextPayload,
            raw: planResponse && typeof planResponse.__raw === 'string' ? planResponse.__raw : undefined
        });
    }

    async _executeStep(message, panel, consoleBuffer) {
        if (!this.activePlan) {
            this.postWebviewEvent(panel, 'planError', { message: 'No active plan.' });
            return;
        }
        const stepId = message.stepId;
        const step = this.activePlan.steps.find(s => s.id === stepId);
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
            const contextPayload = await this.debugService.buildDebugContext(session, this.activePlan.prompt, { consoleBuffer });
            this.activePlan.context = contextPayload;
            this.postWebviewEvent(panel, 'contextSnapshot', { context: contextPayload });
        }
    }

    async _refreshContext(message, panel, consoleBuffer) {
        const session = vscode.debug.activeDebugSession;
        const contextPayload = await this.debugService.buildDebugContext(session, typeof message.prompt === 'string' ? message.prompt : '', { consoleBuffer });
        if (this.activePlan) {
            this.activePlan.context = contextPayload;
        }
        this.postWebviewEvent(panel, 'contextSnapshot', { context: contextPayload });
    }

    async _ready(panel) {
        this.postWebviewEvent(panel, 'updateButtons', { isDebugging: !!vscode.debug.activeDebugSession });
        this._pushBreakpoints(panel);
        this._pushConsole(panel, []);
        await this._pushDebugInfo(panel);
    }

    _buildFallbackPlan(promptText, contextPayload, errorMessage) {
        const reason = errorMessage || 'Unknown error';
        const summary = `Automatic plan unavailable (${reason}). Showing a manual checklist instead.`;
        const steps = [
            {
                id: 'step-1',
                label: 'Review captured debug context',
                detail: 'Check the Context tab to understand the current call stack, scopes, breakpoints, and console output.',
                action: { type: 'comment', message: 'Use the context data already gathered to orient yourself.' }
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
                detail: 'Document observations and any hypotheses in your own words while analyzing the issue.',
                action: { type: 'comment', message: `Plan generation failed: ${reason}` }
            }
        ];
        return {
            title: 'Manual Debug Checklist',
            summary,
            steps
        };
    }
}

module.exports = { MessageHandler };


