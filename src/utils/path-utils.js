const path = require('path');
const vscode = require('vscode');

function truncate(text, maxLength) {
    if (typeof text !== 'string') return text;
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength)}…`;
}

function getRelativePath(fsPathValue) {
    try {
        const folders = vscode.workspace.workspaceFolders;
        if (!folders || folders.length === 0) {
            return fsPathValue;
        }
        for (const folder of folders) {
            const folderPath = folder.uri.fsPath;
            if (fsPathValue.startsWith(folderPath)) {
                const rel = path.relative(folderPath, fsPathValue);
                return rel || path.basename(fsPathValue);
            }
        }
        return fsPathValue;
    } catch {
        return fsPathValue;
    }
}

module.exports = { truncate, getRelativePath };


