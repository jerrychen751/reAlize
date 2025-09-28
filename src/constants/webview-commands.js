const WEBVIEW_COMMAND_WHITELIST = new Set([
    'workbench.action.debug.start',
    'workbench.action.debug.continue',
    'workbench.action.debug.stepOver',
    'workbench.action.debug.stepInto',
    'workbench.action.debug.stepOut',
    'workbench.action.debug.restart',
    'workbench.action.debug.stop'
]);

module.exports = { WEBVIEW_COMMAND_WHITELIST };


