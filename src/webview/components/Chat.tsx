import React, { useEffect, useRef } from 'react';

interface ChatProps {
    history: any[];
    postMessage: (msg: any) => void;
}

export const Chat: React.FC<ChatProps> = ({ history, postMessage }) => {
    const chatLogRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (chatLogRef.current) {
            chatLogRef.current.scrollTop = chatLogRef.current.scrollHeight;
        }
    }, [history]);

    return (
        <div id="chat-log" className="chat-log" ref={chatLogRef}>
            {history.map((msg, idx) => (
                <div key={idx} className={`chat-message ${msg.role}`}>
                    <ChatBubble content={msg.content} type={msg.type} postMessage={postMessage} />
                </div>
            ))}
        </div>
    );
};

const ChatBubble: React.FC<{ content: any; type: string; postMessage: any }> = ({ content, type, postMessage }) => {
    if (type === 'explanation') {
        return <ExplanationBubble text={content} />;
    }
    if (type === 'proactive-warning') {
        return (
            <div className="chat-bubble warning-bubble">
                <div className="warning-header">
                    <i className="codicon codicon-warning"></i>
                    <span>Proactive Mode Enabled</span>
                </div>
                <div className="warning-message">
                    <p><strong>Proactive Mode is now active.</strong></p>
                    <p>This will:</p>
                    <ul>
                        <li>Automatically provide code context to reAlize.</li>
                        <li>Use your reAlize quota.</li>
                        <li>Generate suggestions in the background at smart intervals.</li>
                    </ul>
                    <p>You can disable it anytime using the toggle in the toolbar.</p>
                </div>
            </div>
        );
    }
    if (type === 'breakpoint-prompt') {
        const isAuto = !!content.autoFollowEnabled;
        return (
            <div className="chat-bubble breakpoint-bubble">
                <div className="bp-header">
                    <i className="codicon codicon-debug-breakpoint"></i>
                    <span>Breakpoint hit</span>
                </div>
                <div className="bp-desc">
                    {isAuto
                        ? 'Captured runtime context. reAlize is preparing a follow-up plan.'
                        : 'Captured runtime context. You can ask reAlize to propose the next steps.'}
                </div>
                <div className="bp-actions">
                    <button className="primary" onClick={() => postMessage({ request: 'followupPlan', prompt: 'Follow-up after breakpoint hit' })}>
                        {isAuto ? 'Re-generate with this context' : 'Ask reAlize for a plan'}
                    </button>
                    <button onClick={() => postMessage({ command: 'workbench.action.debug.continue' })}>Continue</button>
                    <button onClick={() => postMessage({ command: 'workbench.action.debug.stepOver' })}>Step Over</button>
                    <button onClick={() => postMessage({ command: 'workbench.action.debug.stepInto' })}>Step Into</button>
                    <button onClick={() => postMessage({ command: 'workbench.action.debug.stepOut' })}>Step Out</button>
                </div>
            </div>
        );
    }
    if (type === 'proactive') {
        const { title, summary, insights } = content;
        return (
            <div className="chat-bubble proactive-bubble">
                <div className="proactive-header">
                    <i className="codicon codicon-lightbulb"></i>
                    <span>{title || 'Proactive Suggestions'}</span>
                </div>
                {summary && <div className="proactive-summary"><RichText text={summary} /></div>}
                {Array.isArray(insights) && insights.length > 0 && (
                    <ul className="proactive-list">
                        {insights.map((it: any, i: number) => {
                             const lineInfo = it.line ? ` (line ${it.line})` : '';
                             const fileInfo = it.file ? `${it.file}${lineInfo}` : '';
                             return (
                                <li key={i} className={`proactive-item sev-${it.severity || 'warning'}`}>
                                    <div className="proactive-message">
                                        <RichText text={`${it.message || ''}${fileInfo ? ` — ${fileInfo}` : ''}`} />
                                    </div>
                                    {it.hint && <div className="proactive-hint"><RichText text={it.hint} /></div>}
                                    {it.codeSample && (
                                        <pre className="code-block"><code>{it.codeSample}</code></pre>
                                    )}
                                </li>
                             );
                        })}
                    </ul>
                )}
            </div>
        );
    }

    // Default text
    return (
        <div className="chat-bubble">
            <RichText text={typeof content === 'string' ? content : JSON.stringify(content)} />
        </div>
    );
};

const ExplanationBubble: React.FC<{ text: string }> = ({ text }) => {
    const diagMatch = text.match(/(?:^|\n)\s*Issue\s*Diagnosis\s*:([^]*?)(?=\n\s*Resolution\s*Strategy\s*:|$)/i);
    const stratMatch = text.match(/(?:^|\n)\s*Resolution\s*Strategy\s*:([^]*$)/i);
    const diagText = diagMatch ? diagMatch[1].trim() : '';
    const stratText = stratMatch ? stratMatch[1].trim() : '';

    if (!diagText && !stratText) {
        return <div className="explanation-bubble"><div className="section-body"><RichText text={text} /></div></div>;
    }

    return (
        <div className="explanation-bubble">
            <div className="section-title">Explanation</div>
            {diagText && (
                <>
                    <div className="section-subtitle">Issue Diagnosis</div>
                    <div className="section-body"><RichText text={diagText} /></div>
                </>
            )}
            {stratText && (
                <>
                    <div className="section-subtitle">Resolution Strategy</div>
                    <div className="section-body"><RichText text={stratText} /></div>
                </>
            )}
        </div>
    );
};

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
