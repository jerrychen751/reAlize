import React from 'react';

interface CallStackProps {
    callStack: any[];
}

export const CallStack: React.FC<CallStackProps> = ({ callStack }) => {
    if (!callStack || callStack.length === 0) {
        return (
            <div id="callstack-container">
                <div className="empty-state">No call stack available.</div>
            </div>
        );
    }

    return (
        <div id="callstack-container">
            <ul className="callstack-list">
                {callStack.map((frame, idx) => (
                    <li key={idx} className="callstack-item">
                        <span className="frame-name">{frame.name || 'frame'}</span>
                        {frame.source && (
                            <span className="frame-source">
                                {frame.source.name || frame.source.path || ''}
                                {frame.line ? `:${frame.line}` : ''}
                            </span>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
};
