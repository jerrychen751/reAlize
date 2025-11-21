/* global acquireVsCodeApi */
import { useEffect, useState } from 'react';

const vscode = acquireVsCodeApi();

export function useVSCodeMessage() {
  const [message, setMessage] = useState<any>(null);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      setMessage(event.data);
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  const postMessage = (msg: any) => {
    vscode.postMessage(msg);
  };

  return { message, postMessage };
}
