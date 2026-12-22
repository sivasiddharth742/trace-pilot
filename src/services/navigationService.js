'use strict';

const fs = require('fs');
const { resolveSourcePath } = require('../utils/pathUtils');

/**
 * Single shared source code navigation service for all programming languages.
 * Safely resolves workspace paths, refuses to silently open untrusted files
 * outside the workspace, reveals the exact line/column, and flashes a highlight.
 */
class NavigationService {
    /**
     * @param {object} options
     * @param {typeof import('vscode')} options.vscode
     * @param {import('./highlightService').HighlightService} [options.highlightService]
     * @param {() => string[]} [options.getWorkspaceRoots]
     * @param {() => boolean} [options.allowExternalNavigation]
     * @param {(filePath: string) => boolean} [options.fileExists]
     */
    constructor({
        vscode,
        highlightService = null,
        getWorkspaceRoots,
        allowExternalNavigation,
        fileExists
    }) {
        this.vscode = vscode;
        this.highlightService = highlightService;
        this.getWorkspaceRoots =
            typeof getWorkspaceRoots === 'function'
                ? getWorkspaceRoots
                : () => (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath);
        this.allowExternalNavigation =
            typeof allowExternalNavigation === 'function' ? allowExternalNavigation : () => false;
        this.fileExists =
            typeof fileExists === 'function'
                ? fileExists
                : (candidate) => {
                      try {
                          return fs.existsSync(candidate);
                      } catch (_error) {
                          return false;
                      }
                  };
    }

    /**
     * Navigate the IDE editor to a normalized error (or a specific stack frame location).
     * @param {object} errorOrLocation - Must contain `filePath`, `line`, `column`.
     * @returns {Promise<{ success: boolean, reason?: string, resolvedPath?: string }>}
     */
    async navigateToError(errorOrLocation) {
        if (!errorOrLocation || !errorOrLocation.filePath) {
            this.vscode.window.showWarningMessage(
                'TracePilot: No source file location is available for this error.'
            );
            return { success: false, reason: 'no-location' };
        }

        const workspaceRoots = this.getWorkspaceRoots();
        const resolved = resolveSourcePath(errorOrLocation.filePath, workspaceRoots, this.fileExists);

        if (!resolved.resolvedPath) {
            this.vscode.window.showWarningMessage(
                'TracePilot: Could not resolve the source file path for this error.'
            );
            return { success: false, reason: 'unresolved-path' };
        }

        if (!this.fileExists(resolved.resolvedPath)) {
            this.vscode.window.showWarningMessage(
                `TracePilot: File not found: ${resolved.resolvedPath}`
            );
            return { success: false, reason: 'file-not-found', resolvedPath: resolved.resolvedPath };
        }

        // Security guard: do not silently open files outside the workspace.
        if (!resolved.inWorkspace && !this.allowExternalNavigation()) {
            const choice = await this.vscode.window.showWarningMessage(
                `TracePilot: This file is outside your current workspace (${resolved.resolvedPath}). Open it anyway?`,
                'Open File',
                'Cancel'
            );
            if (choice !== 'Open File') {
                return { success: false, reason: 'external-denied', resolvedPath: resolved.resolvedPath };
            }
        }

        try {
            const uri = this.vscode.Uri.file(resolved.resolvedPath);
            const document = await this.vscode.workspace.openTextDocument(uri);
            const editor = await this.vscode.window.showTextDocument(document, {
                preview: false,
                preserveFocus: false
            });

            // Convert 1-based line/column values into safe 0-based VS Code positions.
            const maxLineIndex = Math.max(0, document.lineCount - 1);
            const targetLine =
                typeof errorOrLocation.line === 'number' && errorOrLocation.line >= 1
                    ? Math.min(errorOrLocation.line - 1, maxLineIndex)
                    : 0;

            const lineText = document.lineAt(targetLine).text;
            const targetColumn =
                typeof errorOrLocation.column === 'number' && errorOrLocation.column >= 1
                    ? Math.min(errorOrLocation.column - 1, lineText.length)
                    : Math.max(0, lineText.search(/\S|$/));

            const startPosition = new this.vscode.Position(targetLine, targetColumn);

            // Highlight either the explicit diagnostic range or the full target line.
            const endLine =
                typeof errorOrLocation.endLine === 'number' && errorOrLocation.endLine >= 1
                    ? Math.min(errorOrLocation.endLine - 1, maxLineIndex)
                    : targetLine;
            const endLineText = document.lineAt(endLine).text;
            const endColumn =
                typeof errorOrLocation.endColumn === 'number' && errorOrLocation.endColumn >= 1
                    ? Math.min(errorOrLocation.endColumn - 1, endLineText.length)
                    : lineText.length;

            const range = new this.vscode.Range(
                new this.vscode.Position(targetLine, targetColumn),
                new this.vscode.Position(endLine, Math.max(targetColumn, endColumn))
            );

            editor.selection = new this.vscode.Selection(startPosition, startPosition);
            editor.revealRange(range, this.vscode.TextEditorRevealType.InCenter);

            if (this.highlightService) {
                this.highlightService.flashRange(editor, range, errorOrLocation.severity || 'error');
            }

            return { success: true, resolvedPath: resolved.resolvedPath };
        } catch (error) {
            this.vscode.window.showErrorMessage(
                `TracePilot: Failed to open ${resolved.resolvedPath}: ${error.message}`
            );
            return { success: false, reason: 'open-failed', resolvedPath: resolved.resolvedPath };
        }
    }
}

module.exports = { NavigationService };
