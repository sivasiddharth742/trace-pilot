'use strict';

const { toComparablePath } = require('../utils/pathUtils');

/**
 * Manages visual highlights (red for errors, yellow for warnings) and hover
 * explanations for TracePilot runtime errors.
 *
 * Important: TracePilot does NOT create duplicate DiagnosticCollection squiggles
 * for real-time IDE diagnostics that the language server already underlines.
 */
class HighlightService {
    /**
     * @param {object} options
     * @param {typeof import('vscode')} options.vscode
     * @param {import('../core/errorStore').ErrorStore} options.store
     * @param {() => boolean} [options.isEnabled]
     */
    constructor({ vscode, store, isEnabled }) {
        this.vscode = vscode;
        this.store = store;
        this.isEnabled = typeof isEnabled === 'function' ? isEnabled : () => true;

        this.errorDecoration = vscode.window.createTextEditorDecorationType({
            isWholeLine: true,
            backgroundColor: 'rgba(248, 113, 113, 0.14)',
            borderWidth: '0 0 0 3px',
            borderStyle: 'solid',
            borderColor: 'rgba(248, 113, 113, 0.85)',
            overviewRulerColor: 'rgba(248, 113, 113, 0.9)',
            overviewRulerLane: vscode.OverviewRulerLane.Right
        });

        this.warningDecoration = vscode.window.createTextEditorDecorationType({
            isWholeLine: true,
            backgroundColor: 'rgba(250, 204, 21, 0.13)',
            borderWidth: '0 0 0 3px',
            borderStyle: 'solid',
            borderColor: 'rgba(250, 204, 21, 0.85)',
            overviewRulerColor: 'rgba(250, 204, 21, 0.9)',
            overviewRulerLane: vscode.OverviewRulerLane.Right
        });

        this.flashDecoration = vscode.window.createTextEditorDecorationType({
            isWholeLine: true,
            backgroundColor: 'rgba(96, 165, 250, 0.25)',
            borderWidth: '1px 0 1px 0',
            borderStyle: 'solid',
            borderColor: 'rgba(96, 165, 250, 0.8)'
        });

        this.flashTimer = null;
        this.disposables = [];

        this._registerListeners();
    }

    _registerListeners() {
        this.disposables.push(
            this.store.onDidChange(() => {
                this.refreshVisibleEditors();
            })
        );

        this.disposables.push(
            this.vscode.window.onDidChangeVisibleTextEditors(() => {
                this.refreshVisibleEditors();
            })
        );

        // Provide hover explanations for TracePilot runtime errors and enhanced
        // plain-English explanations on lines with active real-time diagnostics.
        const hoverProvider = this.vscode.languages.registerHoverProvider(
            { scheme: 'file' },
            {
                provideHover: (document, position) => this._provideHover(document, position)
            }
        );
        this.disposables.push(hoverProvider);
    }

    /**
     * Reapply highlights across all currently visible editors.
     * Clears highlights automatically when errors are resolved or the setting is disabled.
     */
    refreshVisibleEditors() {
        const editors = this.vscode.window.visibleTextEditors || [];
        if (!this.isEnabled()) {
            for (const editor of editors) {
                editor.setDecorations(this.errorDecoration, []);
                editor.setDecorations(this.warningDecoration, []);
            }
            return;
        }

        // Only apply persistent line backgrounds to runtime errors so we do not
        // clutter lines already underlined by native language servers.
        const runtimeErrors = this.store.getRuntimeErrors();

        for (const editor of editors) {
            if (!editor.document || editor.document.uri.scheme !== 'file') {
                continue;
            }
            const docPath = toComparablePath(editor.document.uri.fsPath);
            const errorRanges = [];
            const warningRanges = [];

            for (const item of runtimeErrors) {
                if (!item.filePath || !item.line) {
                    continue;
                }
                if (toComparablePath(item.filePath) !== docPath) {
                    continue;
                }
                const lineIndex = Math.max(0, Math.min(item.line - 1, editor.document.lineCount - 1));
                const range = editor.document.lineAt(lineIndex).range;
                if (item.severity === 'warning') {
                    warningRanges.push(range);
                } else {
                    errorRanges.push(range);
                }
            }

            editor.setDecorations(this.errorDecoration, errorRanges);
            editor.setDecorations(this.warningDecoration, warningRanges);
        }
    }

    /**
     * Briefly highlight the target line when navigating with "Go to Error".
     * @param {import('vscode').TextEditor} editor
     * @param {import('vscode').Range} range
     */
    flashRange(editor, range) {
        if (!editor || !range) {
            return;
        }
        if (this.flashTimer) {
            clearTimeout(this.flashTimer);
        }
        editor.setDecorations(this.flashDecoration, [range]);
        this.flashTimer = setTimeout(() => {
            try {
                editor.setDecorations(this.flashDecoration, []);
            } catch (_error) {
                // Editor may have been closed before timeout fired.
            }
            this.flashTimer = null;
        }, 1200);
    }

    _provideHover(document, position) {
        if (!this.isEnabled()) {
            return null;
        }
        const docPath = toComparablePath(document.uri.fsPath);
        const lineNumber = position.line + 1;

        const matching = this.store
            .getAllErrors()
            .filter(
                (item) =>
                    item.filePath &&
                    item.line === lineNumber &&
                    toComparablePath(item.filePath) === docPath
            );

        if (matching.length === 0) {
            return null;
        }

        const markdown = new this.vscode.MarkdownString('', true);
        markdown.isTrusted = true;

        for (let i = 0; i < matching.length; i += 1) {
            const err = matching[i];
            if (i > 0) {
                markdown.appendMarkdown('\n\n---\n\n');
            }
            const label = err.source === 'diagnostic' ? 'CODE DIAGNOSTIC' : 'RUNTIME ERROR';
            markdown.appendMarkdown(`**TracePilot — ${label}** (\`${err.errorType}\`)\n\n`);
            markdown.appendMarkdown(`${err.explanation || err.message}\n\n`);
            if (err.suggestion) {
                markdown.appendMarkdown(`**Suggested Fix:** ${err.suggestion}\n\n`);
            }
            const args = encodeURIComponent(JSON.stringify([err.id]));
            markdown.appendMarkdown(
                `[View Full Details](command:tracepilot.viewErrorDetails?${args}) · ` +
                    `[Copy for AI](command:tracepilot.copyErrorContext?${args})`
            );
        }

        return new this.vscode.Hover(markdown);
    }

    dispose() {
        if (this.flashTimer) {
            clearTimeout(this.flashTimer);
            this.flashTimer = null;
        }
        this.errorDecoration.dispose();
        this.warningDecoration.dispose();
        this.flashDecoration.dispose();
        for (const item of this.disposables) {
            if (item && typeof item.dispose === 'function') {
                item.dispose();
            }
        }
        this.disposables = [];
    }
}

module.exports = { HighlightService };
