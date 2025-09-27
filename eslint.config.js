const globals = require("globals");

module.exports = [
    {
        // All files
        ignores: [".vscode-test/"],
        files: ["**/*.js"],
        languageOptions: {
            globals: {
                ...globals.commonjs,
                ...globals.node,
                ...globals.mocha,
            },
            ecmaVersion: 2022,
        },
        rules: {
            "no-const-assign": "warn",
            "no-this-before-super": "warn",
            "no-undef": "warn",
            "no-unreachable": "warn",
            "no-unused-vars": "warn",
            "constructor-super": "warn",
            "valid-typeof": "warn",
        },
    },
    {
        // Webview scripts
        files: ["media/webview.js"],
        languageOptions: {
            globals: {
                ...globals.browser,
                "acquireVsCodeApi": "readonly",
            }
        }
    }
];