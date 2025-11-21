import React from 'react';
import { PlanData, PlanStep } from '../types';

interface PlanProps {
    plan: PlanData;
    onExecuteStep: (stepId: string) => void;
}

export const Plan: React.FC<PlanProps> = ({ plan, onExecuteStep }) => {
    if (!plan || !plan.steps || plan.steps.length === 0) {
        return (
            <div className="chat-bubble">
                <h3>{plan?.title || 'Proposed Plan'}</h3>
                 {plan?.summary && <div className="summary"><RichText text={plan.summary} /></div>}
                 <ol className="steps">
                    <li className="empty-state">No plan generated yet.</li>
                 </ol>
            </div>
        );
    }

    // Group breakpoints
    const groups: any[] = [];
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

    return (
        <div className="chat-bubble">
            <h3>{plan.title || 'Proposed Plan'}</h3>
            {plan.summary && <div className="summary"><RichText text={plan.summary} /></div>}
            <ol className="steps">
                {groups.map((g, idx) => {
                    if (g.kind === 'setBreakpoint' || g.kind === 'removeBreakpoint') {
                        const isSet = g.kind === 'setBreakpoint';
                        const allPending = g.steps.every((s: any) => s.status === 'pending');
                        const allSuccess = g.steps.every((s: any) => s.status === 'success');
                        const status = allSuccess ? 'success' : (allPending ? 'pending' : 'pending');

                        return (
                            <li key={idx} className="step-item">
                                <div className="step-header">
                                    <div className="step-title">{isSet ? 'Apply all suggested breakpoints' : 'Remove all selected breakpoints'}</div>
                                    <div className={`step-status ${status}`} data-status={status}>
                                        <i className={getStatusIconClass(status)}></i>
                                    </div>
                                </div>
                                <div className="step-actions">
                                    <button
                                        onClick={(e) => {
                                            const btn = e.currentTarget;
                                            btn.textContent = isSet ? 'Executed' : 'Removed';
                                            btn.disabled = true;
                                            g.steps.forEach((s: any) => onExecuteStep(s.id));
                                        }}
                                    >
                                        {isSet ? 'Execute All' : 'Remove All'}
                                    </button>
                                </div>
                            </li>
                        );
                    } else {
                        return g.steps.map((step: PlanStep) => (
                            <Step key={step.id} step={step} onExecute={onExecuteStep} />
                        ));
                    }
                })}
            </ol>
        </div>
    );
};

const Step: React.FC<{ step: PlanStep; onExecute: (id: string) => void }> = ({ step, onExecute }) => {
    return (
        <li className="step-item" data-step-id={step.id}>
            <div className="step-header">
                <div className="step-title">{step.label || step.title || step.name || step.summary || step.description || step.id}</div>
                <div className={`step-status ${step.status || 'pending'}`} data-status={step.status || 'pending'}>
                    <i className={getStatusIconClass(step.status || 'pending')}></i>
                </div>
            </div>
            {step.detail && (
                <div className="step-detail"><RichText text={step.detail} /></div>
            )}
            {step.action && step.action.type === 'comment' && step.action.message && !step.detail && (
                <div className="step-detail"><RichText text={step.action.message} /></div>
            )}
            {step.action && step.action.type !== 'comment' && (
                <div className="step-actions">
                    <button onClick={() => onExecute(step.id)}>Execute</button>
                </div>
            )}
        </li>
    );
};

function getStatusIconClass(status: string) {
    switch ((status || '').toLowerCase()) {
        case 'success': return 'codicon codicon-pass';
        case 'failed': return 'codicon codicon-error';
        case 'running': return 'codicon codicon-sync';
        case 'cancelled': return 'codicon codicon-circle-slash';
        case 'pending':
        default: return 'codicon codicon-circle-outline';
    }
}

const RichText: React.FC<{ text: string }> = ({ text }) => {
    // Simple rich text renderer handling code blocks and inline code
    const parts = [];
    const fenceRegex = /```([\w+-]*)\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let match;

    while ((match = fenceRegex.exec(text)) !== null) {
        const before = text.slice(lastIndex, match.index);
        if (before) parts.push(<InlineText key={`text-${lastIndex}`} text={before} />);

        const lang = (match[1] || '').toLowerCase();
        const codeText = match[2] || '';
        parts.push(
            <pre key={`code-${match.index}`} className="code-block">
                <code data-lang={lang}>{codeText.replace(/\n+$/, '')}</code>
            </pre>
        );
        lastIndex = fenceRegex.lastIndex;
    }
    const tail = text.slice(lastIndex);
    if (tail) parts.push(<InlineText key={`text-${lastIndex}`} text={tail} />);

    return <>{parts}</>;
};

const InlineText: React.FC<{ text: string }> = ({ text }) => {
    const parts = [];
    const inlineRegex = /`([^`]+)`/g;
    let last = 0;
    let m;
    while ((m = inlineRegex.exec(text)) !== null) {
        const preText = text.slice(last, m.index);
        if (preText) parts.push(preText);
        parts.push(<code key={m.index} className="inline-code">{m[1]}</code>);
        last = inlineRegex.lastIndex;
    }
    const rest = text.slice(last);
    if (rest) parts.push(rest);
    return <>{parts}</>;
};
