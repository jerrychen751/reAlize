import React from 'react';

interface VariablesProps {
    variables: any[];
}

export const Variables: React.FC<VariablesProps> = ({ variables }) => {
    if (!variables || variables.length === 0) {
        return (
            <div id="variables-container">
                <div className="empty-state">No variables available.</div>
            </div>
        );
    }

    return (
        <div id="variables-container">
            {variables.map((scope, idx) => (
                <div key={idx} className="scope">
                    <div className="scope-name">{scope.scope || scope.frame || 'Scope'}</div>
                    <ul className="variables-list">
                        {(scope.variables || []).map((v: any, vIdx: number) => (
                            <li key={vIdx} className="variable-item">
                                <span className="variable-name">{v.name}</span>
                                <span className="variable-value"> {v.value}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
        </div>
    );
};
