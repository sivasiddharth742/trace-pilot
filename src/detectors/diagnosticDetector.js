'use strict';

/**
 * Default directories excluded from background workspace warmup discovery.
 * Prevents wasting CPU/RAM scanning dependencies, VCS metadata, or build outputs.
 */
const EXCLUDED_DIR_GLOB =
    '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/.next/**,**/.nuxt/**,**/out/**,**/coverage/**,**/__pycache__/**,**/.venv/**,**/venv/**,**/target/**,**/vendor/**,**/.gradle/**,**/bin/**,**/obj/**}';

const SUPPORTED_SOURCE_GLOB =
    '**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,py,java,c,h,cpp,cc,cxx,hpp,cs,go,rs,php,json}';

const MAX_WARMUP_FILE_BYTES = 256 * 1024;

/**
 * Return true when a file path falls inside an excluded generated/dependency folder.
 * @param {string} fsPath
 * @returns {boolean}
 */
function isExcludedPath(fsPath) {
    if (!fsPath || typeof fsPath !== 'string') {
        return true;
    }
    const normalized = `/${fsPath.replace(/\\/g, '/').toLowerCase()}/`;
    const blocked = [
        '/node_modules/',
        '/.git/',
        '/dist/',
        '/build/',
        '/.next/',
        '/.nuxt/',
        '/out/',
        '/coverage/',
        '/__pycache__/',
        '/.venv/',
        '/venv/',
        '/target/',
        '/vendor/',
        '/.gradle/'
    ];
    return blocked.some((segment) => normalized.includes(segment));
}

/**
 * Mirrors real-time diagnostics provided by the IDE and installed language servers.
 * Monitors the full workspace lifecycle automatically:
 *   - Initial scan of all published diagnostics on activation
 *   - Bounded, cancellable background warmup so language servers analyze closed files
 *   - New files, opened files, edits (unsaved), saves, renames, deletions, and folder changes
 *
 * TracePilot does NOT build separate compilers, execute project code, or duplicate red underlines.
 */
class DiagnosticDetector {
    /**
     * @param {object} options
     * @param {typeof import('vscode')} options.vscode
     * @param {import('../core/errorEngine').ErrorEngine} options.errorEngine
     * @param {import('../core/errorStore').ErrorStore} options.store
     * @param {() => boolean} [options.isEnabled]
     * @param {() => boolean} [options.includeWarnings]
     * @param {() => number} [options.getDebounceMs]
     * @param {() => boolean} [options.isWarmupEnabled]
     * @param {() => number} [options.getMaxWarmupFiles]
     * @param {(status: object) => void} [options.onStatusChange]
     */
    constructor({
        vscode,
        errorEngine,
        store,
        isEnabled,
        includeWarnings,
        getDebounceMs,
        isWarmupEnabled,
        getMaxWarmupFiles,
        onStatusChange
    }) {
        this.vscode = vscode;
        this.errorEngine = errorEngine;
        this.store = store;
        this.isEnabled = typeof isEnabled === 'function' ? isEnabled : () => true;
        this.includeWarnings = typeof includeWarnings === 'function' ? includeWarnings : () => true;
        this.getDebounceMs = typeof getDebounceMs === 'function' ? getDebounceMs : () => 250;
        this.isWarmupEnabled = typeof isWarmupEnabled === 'function' ? isWarmupEnabled : () => true;
        this.getMaxWarmupFiles =
            typeof getMaxWarmupFiles === 'function' ? getMaxWarmupFiles : () => 50;
        this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};

        this.disposables = [];
        this.pendingUris = new Map();
        this.debounceTimer = null;
        this.warmupToken = 0;
        this.started = false;
        this.scanStatus = {
            state: 'idle',
            warmedFiles: 0,
            warmupLimit: 50,
            truncated: false
        };
    }

    /**
     * Start listening to diagnostic & workspace file lifecycle events and scan immediately.
     */
    start() {
        if (this.started) {
            return;
        }
        this.started = true;

        // 1. Live diagnostic updates from any installed language server.
        this.disposables.push(
            this.vscode.languages.onDidChangeDiagnostics((event) => {
                if (!this.isEnabled()) {
                    return;
                }
                for (const uri of event.uris || []) {
                    this.pendingUris.set(uri.toString(), uri);
                }
                this._scheduleFlush();
            })
        );

        // 2. Active editor switches.
        this.disposables.push(
            this.vscode.window.onDidChangeActiveTextEditor((editor) => {
                if (!this.isEnabled() || !editor || !editor.document) {
                    return;
                }
                this._queueUri(editor.document.uri);
            })
        );

        // 3. Newly opened documents.
        if (typeof this.vscode.workspace.onDidOpenTextDocument === 'function') {
            this.disposables.push(
                this.vscode.workspace.onDidOpenTextDocument((document) => {
                    if (!this.isEnabled() || !document) {
                        return;
                    }
                    this._queueUri(document.uri);
                })
            );
        }

        // 4. Unsaved text edits (debounced).
        this.disposables.push(
            this.vscode.workspace.onDidChangeTextDocument((event) => {
                if (!this.isEnabled() || !event.document) {
                    return;
                }
                this._queueUri(event.document.uri);
            })
        );

        // 5. Saved files.
        if (typeof this.vscode.workspace.onDidSaveTextDocument === 'function') {
            this.disposables.push(
                this.vscode.workspace.onDidSaveTextDocument((document) => {
                    if (!this.isEnabled() || !document) {
                        return;
                    }
                    this._queueUri(document.uri);
                })
            );
        }

        // 6. Newly created files — softly open in background so language servers inspect them.
        if (typeof this.vscode.workspace.onDidCreateFiles === 'function') {
            this.disposables.push(
                this.vscode.workspace.onDidCreateFiles((event) => {
                    if (!this.isEnabled()) {
                        return;
                    }
                    this._handleCreatedFiles(event.files || []).catch(() => {});
                })
            );
        }

        // 7. Renamed files — drop old URI diagnostics and inspect the new URI.
        if (typeof this.vscode.workspace.onDidRenameFiles === 'function') {
            this.disposables.push(
                this.vscode.workspace.onDidRenameFiles((event) => {
                    if (!this.isEnabled()) {
                        return;
                    }
                    for (const entry of event.files || []) {
                        if (entry.oldUri) {
                            this.errorEngine.processDiagnosticsForFile(entry.oldUri.toString(), []);
                        }
                        if (entry.newUri) {
                            this._queueUri(entry.newUri);
                        }
                    }
                    this._handleCreatedFiles((event.files || []).map((entry) => entry.newUri)).catch(
                        () => {}
                    );
                })
            );
        }

        // 8. Deleted files — remove stale diagnostics immediately.
        if (typeof this.vscode.workspace.onDidDeleteFiles === 'function') {
            this.disposables.push(
                this.vscode.workspace.onDidDeleteFiles((event) => {
                    for (const uri of event.files || []) {
                        if (uri) {
                            this.pendingUris.delete(uri.toString());
                            this.errorEngine.processDiagnosticsForFile(uri.toString(), []);
                        }
                    }
                })
            );
        }

        // 9. Multi-root workspace folder additions/removals.
        if (typeof this.vscode.workspace.onDidChangeWorkspaceFolders === 'function') {
            this.disposables.push(
                this.vscode.workspace.onDidChangeWorkspaceFolders(() => {
                    if (!this.isEnabled()) {
                        return;
                    }
                    this.scanAll();
                    this.warmupWorkspace().catch(() => {});
                })
            );
        }

        // Initial immediate scan + bounded background warmup.
        this.scanAll();
        this.warmupWorkspace().catch(() => {});
    }

    /**
     * Return current workspace scan status for the TracePilot UI.
     * @returns {object}
     */
    getStatus() {
        return { ...this.scanStatus };
    }

    /**
     * Scan every diagnostic currently published across the IDE and prune vanished files.
     */
    scanAll() {
        if (!this.isEnabled()) {
            this.store.clearDiagnostics();
            this._updateStatus({ state: 'disabled', warmedFiles: 0, truncated: false });
            return;
        }

        const allEntries = this.vscode.languages.getDiagnostics() || [];
        const activeFileKeys = new Set();

        for (const [uri, diagnostics] of allEntries) {
            if (!uri || uri.scheme !== 'file') {
                continue;
            }
            const fileKey = uri.toString();
            activeFileKeys.add(fileKey);
            this._processUri(uri, diagnostics);
        }

        this.store.pruneDiagnosticFiles(activeFileKeys);
    }

    /**
     * Softly open a bounded number of workspace source files (no visible editor tabs,
     * no code execution) so lazy language servers publish diagnostics on folder open.
     * Cancellable and safe for low-spec laptops.
     */
    async warmupWorkspace() {
        if (!this.isEnabled() || !this.isWarmupEnabled()) {
            this._updateStatus({ state: 'idle', warmedFiles: 0, truncated: false });
            return;
        }

        if (typeof this.vscode.workspace.findFiles !== 'function') {
            this._updateStatus({ state: 'complete', warmedFiles: 0, truncated: false });
            return;
        }

        const token = ++this.warmupToken;
        const limit = Math.max(5, Math.min(200, this.getMaxWarmupFiles()));
        this._updateStatus({ state: 'scanning', warmedFiles: 0, warmupLimit: limit, truncated: false });

        let files = [];
        try {
            // Request limit + 1 so we can accurately report if workspace exceeded the cap.
            files = await this.vscode.workspace.findFiles(
                SUPPORTED_SOURCE_GLOB,
                EXCLUDED_DIR_GLOB,
                limit + 1
            );
        } catch (_error) {
            if (token === this.warmupToken) {
                this._updateStatus({ state: 'complete', warmedFiles: 0, warmupLimit: limit, truncated: false });
            }
            return;
        }

        if (token !== this.warmupToken) {
            return;
        }

        const truncated = files.length > limit;
        const queue = files.slice(0, limit).filter((uri) => uri && uri.scheme === 'file' && !isExcludedPath(uri.fsPath));

        let warmed = 0;
        for (const uri of queue) {
            if (token !== this.warmupToken || !this.isEnabled()) {
                return;
            }

            try {
                // Skip oversized files to keep memory usage low.
                if (this.vscode.workspace.fs && typeof this.vscode.workspace.fs.stat === 'function') {
                    const stat = await this.vscode.workspace.fs.stat(uri);
                    if (stat && stat.size > MAX_WARMUP_FILE_BYTES) {
                        continue;
                    }
                }
                await this.vscode.workspace.openTextDocument(uri);
                warmed += 1;
                this._queueUri(uri);
            } catch (_error) {
                // Ignore binary, deleted, or unreadable files silently.
            }

            // Yield briefly so the UI thread stays responsive during startup.
            await new Promise((resolve) => setTimeout(resolve, 15));
        }

        if (token === this.warmupToken) {
            this._updateStatus({
                state: 'complete',
                warmedFiles: warmed,
                warmupLimit: limit,
                truncated
            });
            // Flush any diagnostics published during warmup.
            this._flushPending();
        }
    }

    async _handleCreatedFiles(uris) {
        for (const uri of uris) {
            if (!uri || uri.scheme !== 'file' || isExcludedPath(uri.fsPath)) {
                continue;
            }
            if (!isSupportedSourceExtension(uri.fsPath)) {
                continue;
            }
            try {
                if (typeof this.vscode.workspace.openTextDocument === 'function') {
                    await this.vscode.workspace.openTextDocument(uri);
                }
                this._queueUri(uri);
            } catch (_error) {
                // Ignore transient file creation races.
            }
        }
    }

    _queueUri(uri) {
        if (!uri || uri.scheme !== 'file') {
            return;
        }
        this.pendingUris.set(uri.toString(), uri);
        this._scheduleFlush();
    }

    _scheduleFlush() {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }
        const delay = Math.max(50, Math.min(2000, this.getDebounceMs()));
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            this._flushPending();
        }, delay);
    }

    _flushPending() {
        if (!this.isEnabled()) {
            this.pendingUris.clear();
            this.store.clearDiagnostics();
            return;
        }

        const entries = Array.from(this.pendingUris.values());
        this.pendingUris.clear();

        for (const uri of entries) {
            if (uri.scheme !== 'file') {
                continue;
            }
            const diagnostics = this.vscode.languages.getDiagnostics(uri) || [];
            this._processUri(uri, diagnostics);
        }
    }

    _processUri(uri, diagnostics) {
        const fileKey = uri.toString();
        if (!Array.isArray(diagnostics) || diagnostics.length === 0) {
            this.errorEngine.processDiagnosticsForFile(fileKey, []);
            return;
        }

        const allowWarnings = this.includeWarnings();
        const languageId = this._detectLanguageId(uri);
        const mapped = [];

        for (const diag of diagnostics) {
            if (diag.source && String(diag.source).toLowerCase() === 'tracepilot') {
                continue;
            }

            const severity = this._mapSeverity(diag.severity);
            if (!allowWarnings && severity !== 'error') {
                continue;
            }
            if (severity !== 'error' && severity !== 'warning') {
                continue;
            }

            const startLine = diag.range && diag.range.start ? diag.range.start.line + 1 : null;
            const startCol = diag.range && diag.range.start ? diag.range.start.character + 1 : null;
            const endLine = diag.range && diag.range.end ? diag.range.end.line + 1 : null;
            const endCol = diag.range && diag.range.end ? diag.range.end.character + 1 : null;

            const codeValue = this._extractCode(diag.code);
            const message = String(diag.message || '').trim();
            if (!message) {
                continue;
            }

            const category = this._inferCategory(message, diag.source);
            const errorType = codeValue
                ? `${diag.source || 'Diagnostic'} (${codeValue})`
                : category === 'syntax'
                  ? 'SyntaxError'
                  : severity === 'warning'
                    ? 'Warning'
                    : 'CodeError';

            mapped.push({
                language: languageId,
                category,
                severity,
                errorType,
                code: codeValue,
                message,
                filePath: uri.fsPath,
                line: startLine,
                column: startCol,
                endLine,
                endColumn: endCol,
                diagnosticSource: diag.source ? String(diag.source) : 'IDE Language Server',
                rawError: `${uri.fsPath}${startLine ? `:${startLine}` : ''}${
                    startCol ? `:${startCol}` : ''
                } — ${message}`
            });
        }

        this.errorEngine.processDiagnosticsForFile(fileKey, mapped);
    }

    _updateStatus(partial) {
        this.scanStatus = { ...this.scanStatus, ...partial };
        this.onStatusChange(this.getStatus());
    }

    _mapSeverity(severity) {
        const DiagnosticSeverity = this.vscode.DiagnosticSeverity;
        if (severity === DiagnosticSeverity.Error) return 'error';
        if (severity === DiagnosticSeverity.Warning) return 'warning';
        if (severity === DiagnosticSeverity.Information) return 'info';
        return 'hint';
    }

    _extractCode(code) {
        if (code === undefined || code === null || code === '') {
            return null;
        }
        if (typeof code === 'object' && code.value !== undefined) {
            return String(code.value);
        }
        return String(code);
    }

    _inferCategory(message, source) {
        const text = `${source || ''} ${message}`.toLowerCase();
        if (
            /unterminated|syntax|expected|unexpected token|missing|bracket|parenthes|brace|semicolon|indent/.test(
                text
            )
        ) {
            return 'syntax';
        }
        if (/type|assignable|ts\d{4}|cannot convert|incompatible/.test(text)) {
            return 'type';
        }
        if (/cannot find module|import|unresolved|no module named/.test(text)) {
            return 'config';
        }
        return 'diagnostic';
    }

    _detectLanguageId(uri) {
        const openDoc = (this.vscode.workspace.textDocuments || []).find(
            (doc) => doc.uri.toString() === uri.toString()
        );
        if (openDoc && openDoc.languageId && openDoc.languageId !== 'plaintext') {
            return normalizeLanguageId(openDoc.languageId);
        }

        const lower = (uri.fsPath || '').toLowerCase();
        if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs') || lower.endsWith('.jsx')) {
            return 'javascript';
        }
        if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts') || lower.endsWith('.tsx')) {
            return 'typescript';
        }
        if (lower.endsWith('.py')) return 'python';
        if (lower.endsWith('.java')) return 'java';
        if (lower.endsWith('.c') || lower.endsWith('.h')) return 'c';
        if (lower.endsWith('.cpp') || lower.endsWith('.cc') || lower.endsWith('.cxx') || lower.endsWith('.hpp')) {
            return 'cpp';
        }
        if (lower.endsWith('.cs')) return 'csharp';
        if (lower.endsWith('.go')) return 'go';
        if (lower.endsWith('.rs')) return 'rust';
        if (lower.endsWith('.php')) return 'php';
        if (lower.endsWith('.json')) return 'json';
        if (lower.endsWith('.html')) return 'html';
        if (lower.endsWith('.css')) return 'css';
        return 'unknown';
    }

    dispose() {
        this.warmupToken += 1;
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        this.pendingUris.clear();
        for (const item of this.disposables) {
            if (item && typeof item.dispose === 'function') {
                item.dispose();
            }
        }
        this.disposables = [];
        this.started = false;
    }
}

function isSupportedSourceExtension(fsPath) {
    return /\.(js|mjs|cjs|jsx|ts|mts|cts|tsx|py|java|c|h|cpp|cc|cxx|hpp|cs|go|rs|php|json)$/i.test(
        fsPath || ''
    );
}

function normalizeLanguageId(languageId) {
    const id = String(languageId).toLowerCase();
    if (id === 'javascriptreact') return 'javascript';
    if (id === 'typescriptreact') return 'typescript';
    return id;
}

module.exports = {
    DiagnosticDetector,
    EXCLUDED_DIR_GLOB,
    SUPPORTED_SOURCE_GLOB,
    isExcludedPath
};
