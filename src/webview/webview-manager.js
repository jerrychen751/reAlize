const vscode = require('vscode');
const path = require('path');

class WebviewManager {
    constructor({ onMessage }) {
        this.onMessage = typeof onMessage === 'function' ? onMessage : async () => {};
        this.currentPanel = undefined;
    }

    createOrReveal(context) {
        if (this.currentPanel) {
            try { this.currentPanel.reveal(vscode.ViewColumn.One); } catch {}
            return this.currentPanel;
        }
        const panel = vscode.window.createWebviewPanel(
            'debuggerWebview',
            'reAlize: Control Panel',
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.file(path.join(context.extensionPath, 'media')),
                    vscode.Uri.file(path.join(context.extensionPath, 'node_modules', '@vscode', 'codicons', 'dist'))
                ]
            }
        );

        this.currentPanel = panel;
        panel.onDidDispose(() => { this.currentPanel = undefined; }, null, context.subscriptions);
        panel.webview.html = this.getWebviewContent(panel.webview, context.extensionPath);
        panel.webview.onDidReceiveMessage(async (message) => {
            try {
                await this.onMessage(message, panel, context);
            } catch (err) {
                vscode.window.showErrorMessage(`reAlize webview error: ${String(err?.message || err)}`);
            }
        }, undefined, context.subscriptions);
        return panel;
    }

    getWebviewContent(webview, extensionPath) {
        const fs = require('fs');
        const htmlPath = path.join(extensionPath, 'media', 'webview.html');
        let htmlContent = fs.readFileSync(htmlPath, 'utf8');

        const cssUri = webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'media', 'webview.css')));
        const jsUri = webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'media', 'webview.js')));
        const codiconCssUri = webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css')));

        htmlContent = htmlContent.replace('${cssUri}', cssUri.toString());
        htmlContent = htmlContent.replace('${jsUri}', jsUri.toString());
        htmlContent = htmlContent.replace('${codiconCssUri}', codiconCssUri.toString());
        return htmlContent;
    }
}

module.exports = { WebviewManager };


