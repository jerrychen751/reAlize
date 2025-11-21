import React, { useState, useEffect, useRef } from 'react';
import { useVSCodeMessage } from './hooks/useVSCodeMessage';
import { Chat } from './components/Chat';
import { Toolbar } from './components/Toolbar';
import { Plan } from './components/Plan';
import { Variables } from './components/Variables';
import { CallStack } from './components/CallStack';
import { ProactiveState } from './types';

export default function App() {
  const { message, postMessage } = useVSCodeMessage();
  const [isDebugging, setIsDebugging] = useState(false);
  const [chatHistory, setChatHistory] = useState<any[]>([]);
  const [plan, setPlan] = useState<any>(null);
  const [variables, setVariables] = useState<any[]>([]);
  const [callStack, setCallStack] = useState<any[]>([]);
  const [proactiveEnabled, setProactiveEnabled] = useState(false);
  const [isThinking, setIsThinking] = useState(false);
  const [planStatus, setPlanStatus] = useState<string>('');
  const [planStatusType, setPlanStatusType] = useState<'info' | 'loading' | 'error'>('info');

  useEffect(() => {
    // Initial ready signal
    postMessage({ request: 'ready' });
    postMessage({ request: 'breakpoints' });
    postMessage({ request: 'console' });
    postMessage({ request: 'getProactiveState' });
  }, []);

  useEffect(() => {
    if (!message) return;

    const type = message.type || message.command;

    // Fast-path: Plan update
    if (message.plan && Array.isArray(message.plan.steps)) {
       setPlanStatus('Plan ready.');
       setPlanStatusType('info');
       setIsThinking(false);
       setPlan(message.plan);

       // Add explanation to chat
       const explanation = extractExplanationFromMessage(message);
       setChatHistory(prev => [...prev, { role: 'ai', content: explanation, type: 'explanation' }]);
       return;
    }

    switch (type) {
      case 'updateButtons':
        setIsDebugging(!!message.isDebugging);
        if (!message.isDebugging) {
          setVariables([]);
          setCallStack([]);
        }
        break;
      case 'updateDebugInfo':
        setVariables(message.variables || []);
        setCallStack(message.callStack || []);
        break;
      case 'planLoading':
        setPlanStatus('Generating plan...');
        setPlanStatusType('loading');
        setIsThinking(true);
        break;
      case 'planReady':
        setPlanStatus('Plan ready.');
        setPlanStatusType('info');
        setIsThinking(false);
        setPlan(message.plan);
        const explanation = extractExplanationFromMessage(message);
        setChatHistory(prev => [...prev, { role: 'ai', content: explanation, type: 'explanation' }]);
        break;
      case 'planError':
        setPlanStatus(`⚠️ ${message.message}`);
        setPlanStatusType('error');
        setIsThinking(false);
        setChatHistory(prev => [...prev, { role: 'ai', content: `⚠️ ${message.message}`, type: 'error' }]);
        break;
      case 'planStepUpdate':
         if (plan) {
             setPlan((prevPlan: any) => {
                 if (!prevPlan || !prevPlan.steps) return prevPlan;
                 const newSteps = prevPlan.steps.map((step: any) => {
                     if (step.id === message.stepId) {
                         return { ...step, status: message.status, detail: message.detail };
                     }
                     return step;
                 });
                 return { ...prevPlan, steps: newSteps };
             });
         }
         break;
      case 'breakpointPrompt':
        setChatHistory(prev => [...prev, { role: 'ai', content: message, type: 'breakpoint-prompt' }]);
        break;
      case 'proactiveInsights':
        setChatHistory(prev => [...prev, { role: 'ai', content: message, type: 'proactive' }]);
        break;
      case 'proactiveState':
        setProactiveEnabled(!!message.enabled);
        break;
      case 'batchApplyResult':
        setChatHistory(prev => [...prev, { role: 'ai', content: `Applied ${message.applied||0} breakpoint(s).${message.error ? ' Error: ' + message.error : ''}`, type: 'text' }]);
        break;
    }
  }, [message]);

  const handleSendMessage = (text: string) => {
    setChatHistory(prev => [...prev, { role: 'user', content: text, type: 'text' }]);
    setPlanStatus('Generating plan...');
    setPlanStatusType('loading');
    setIsThinking(true);
    postMessage({ request: 'startPlan', prompt: text });
  };

  const handleExecuteStep = (stepId: string) => {
      postMessage({ request: 'executeStep', stepId });
  };

  const handleToggleProactive = (enabled: boolean) => {
      setProactiveEnabled(enabled);
      postMessage({ request: 'toggleProactive', enabled });
      if (enabled) {
          setChatHistory(prev => [...prev, { role: 'ai', type: 'proactive-warning', content: {} }]);
      }
  };

  return (
    <div className="glass-container">
      <Toolbar
        isDebugging={isDebugging}
        postMessage={postMessage}
        proactiveEnabled={proactiveEnabled}
        onToggleProactive={handleToggleProactive}
      />

      <div className="main chat-grid">
        <section className={`panel chat-panel ${isThinking ? 'ai-thinking' : ''}`} id="chat-panel">
            <header>
                <h2>reAlize Assistant</h2>
                <p className="subtitle">Ask a question or describe the issue, and reAlize will propose a plan.</p>
            </header>
            <Chat history={chatHistory} postMessage={postMessage} />
            <div id="plan-status" className={`status ${planStatusType}`}>
                {planStatusType === 'loading' ? (
                    <span className="wave-text">
                       {planStatus.split('').map((char, i) => (
                           <span key={i} style={{animationDelay: `${(i * 0.08).toFixed(2)}s`}} className="wave-char">{char === ' ' ? '\u00A0' : char}</span>
                       ))}
                    </span>
                ) : planStatus}
            </div>
            <div className="chat-input-row">
                <input
                    id="chat-input"
                    type="text"
                    placeholder="Describe your issue or ask a question…"
                    autoComplete="off"
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            const target = e.target as HTMLInputElement;
                            if (target.value.trim()) {
                                handleSendMessage(target.value.trim());
                                target.value = '';
                            }
                        }
                    }}
                />
                <button
                    id="chat-send"
                    className="primary"
                    title="Send"
                    onClick={() => {
                        const input = document.getElementById('chat-input') as HTMLInputElement;
                        if (input && input.value.trim()) {
                            handleSendMessage(input.value.trim());
                            input.value = '';
                        }
                    }}
                >
                    <i className="codicon codicon-send"></i>
                </button>
            </div>
        </section>

        <section className={`panel ${isThinking ? 'ai-thinking' : ''}`} id="context-panel">
            <header>
                <h2>Plan</h2>
            </header>
            <div id="plan-container">
               {plan && <Plan plan={plan} onExecuteStep={handleExecuteStep} />}
            </div>
            <div style={{marginTop: '10px', borderTop: '1px solid var(--vscode-widget-border)'}}>
                 <Variables variables={variables} />
                 <CallStack callStack={callStack} />
            </div>
        </section>
      </div>
    </div>
  );
}

function extractExplanationFromMessage(msg: any) {
    const plan = msg?.plan || {};
    const raw = msg?.raw;

    // Helper to format
    const formatExplanation = (expl: any) => {
         if (typeof expl === 'string') return expl.trim();
         if (expl && typeof expl === 'object') {
             const diag = expl['Issue Diagnosis'] || expl.diagnosis;
             const strat = expl['Resolution Strategy'] || expl.strategy;
             const parts = [];
             if (typeof diag === 'string' && diag.trim()) parts.push(`Issue Diagnosis: ${diag.trim()}`);
             if (typeof strat === 'string' && strat.trim()) parts.push(`Resolution Strategy: ${strat.trim()}`);
             if (parts.length) return parts.join('\n\n');
             return JSON.stringify(expl, null, 2);
         }
         return '';
    };

    let direct = formatExplanation(plan.explanation);
    if (direct) return direct;

    if (raw && typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            const fromRaw = formatExplanation(parsed?.explanation);
            if (fromRaw) return fromRaw;
        } catch {}
    }

    const title = plan?.title || 'Plan';
    const stepsCount = Array.isArray(plan?.steps) ? plan.steps.length : 0;
    return `Explanation not provided by the model. ${title} includes ${stepsCount} step${stepsCount === 1 ? '' : 's'}.`;
}
