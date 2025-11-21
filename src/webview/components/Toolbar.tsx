import React from 'react';

interface ToolbarProps {
    isDebugging: boolean;
    postMessage: (msg: any) => void;
    proactiveEnabled: boolean;
    onToggleProactive: (enabled: boolean) => void;
}

export const Toolbar: React.FC<ToolbarProps> = ({ isDebugging, postMessage, proactiveEnabled, onToggleProactive }) => {
    return (
        <div className="toolbar">
            <button id="continue" title="Continue" disabled={!isDebugging} onClick={() => postMessage({ command: 'workbench.action.debug.continue' })}><i className="codicon codicon-debug-continue"></i></button>
            <button id="step-over" title="Step Over" disabled={!isDebugging} onClick={() => postMessage({ command: 'workbench.action.debug.stepOver' })}><i className="codicon codicon-debug-step-over"></i></button>
            <button id="step-into" title="Step Into" disabled={!isDebugging} onClick={() => postMessage({ command: 'workbench.action.debug.stepInto' })}><i className="codicon codicon-debug-step-into"></i></button>
            <button id="step-out" title="Step Out" disabled={!isDebugging} onClick={() => postMessage({ command: 'workbench.action.debug.stepOut' })}><i className="codicon codicon-debug-step-out"></i></button>
            <button id="restart" title="Restart" disabled={!isDebugging} onClick={() => postMessage({ command: 'workbench.action.debug.restart' })}><i className="codicon codicon-debug-restart"></i></button>
            <button id="stop" title="Stop" disabled={!isDebugging} onClick={() => postMessage({ command: 'workbench.action.debug.stop' })}><i className="codicon codicon-debug-stop"></i></button>
            <button id="refresh-context" className="right" title="Refresh context" onClick={() => postMessage({ request: 'refreshContext' })}><i className="codicon codicon-refresh"></i></button>
            <div className="right-toggle">
                <label htmlFor="proactive-toggle">Proactive Mode</label>
                <input
                    type="checkbox"
                    id="proactive-toggle"
                    checked={proactiveEnabled}
                    onChange={(e) => onToggleProactive(e.target.checked)}
                />
            </div>
        </div>
    );
};
