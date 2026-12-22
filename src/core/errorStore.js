'use strict';

/**
 * Stores both real-time IDE diagnostics and bounded runtime error history.
 * Uses simple in-memory Maps and Arrays — no database, minimal RAM usage.
 */
class ErrorStore {
    /**
     * @param {{ maxRuntimeErrors?: number }} options
     */
    constructor(options = {}) {
        this.maxRuntimeErrors =
            typeof options.maxRuntimeErrors === 'number' && options.maxRuntimeErrors > 0
                ? options.maxRuntimeErrors
                : 100;

        // Real-time diagnostics grouped by normalized document URI key.
        // Replacing or deleting a file's array automatically clears resolved errors.
        this.diagnosticsByFile = new Map();

        // Runtime errors stored newest-first, bounded to `maxRuntimeErrors`.
        this.runtimeErrors = [];

        // Listeners notified whenever the store changes.
        this.listeners = new Set();
    }

    /**
     * Update the maximum number of runtime errors retained in session history.
     * @param {number} limit
     */
    setMaxRuntimeErrors(limit) {
        if (typeof limit === 'number' && limit >= 10 && limit <= 500) {
            this.maxRuntimeErrors = limit;
            if (this.runtimeErrors.length > limit) {
                this.runtimeErrors.length = limit;
                this._emitChange();
            }
        }
    }

    /**
     * Subscribe to store updates. Returns a disposable object with `.dispose()`.
     * @param {(snapshot: object) => void} listener
     * @returns {{ dispose: () => void }}
     */
    onDidChange(listener) {
        this.listeners.add(listener);
        return {
            dispose: () => {
                this.listeners.delete(listener);
            }
        };
    }

    /**
     * Replace all real-time diagnostics for a single file URI key.
     * Passing an empty array removes that file's diagnostics completely.
     * @param {string} fileKey
     * @param {object[]} errors
     */
    setDiagnosticsForFile(fileKey, errors) {
        if (!fileKey) {
            return;
        }
        if (!Array.isArray(errors) || errors.length === 0) {
            const existed = this.diagnosticsByFile.delete(fileKey);
            if (existed) {
                this._emitChange();
            }
            return;
        }
        this.diagnosticsByFile.set(fileKey, errors);
        this._emitChange();
    }

    /**
     * Remove diagnostics for any file URI key that is no longer present in `activeFileKeys`.
     * @param {Set<string>} activeFileKeys
     */
    pruneDiagnosticFiles(activeFileKeys) {
        let changed = false;
        for (const existingKey of Array.from(this.diagnosticsByFile.keys())) {
            if (!activeFileKeys.has(existingKey)) {
                this.diagnosticsByFile.delete(existingKey);
                changed = true;
            }
        }
        if (changed) {
            this._emitChange();
        }
    }

    /**
     * Clear all real-time diagnostics (used when feature is disabled or cleared).
     */
    clearDiagnostics() {
        if (this.diagnosticsByFile.size === 0) {
            return;
        }
        this.diagnosticsByFile.clear();
        this._emitChange();
    }

    /**
     * Add a runtime error to the bounded session history.
     * Duplicate errors (same `id`) increment `repeatCount` and move to the top
     * instead of filling the panel with identical entries.
     * @param {object} errorItem
     * @returns {{ error: object, isDuplicate: boolean }}
     */
    addRuntimeError(errorItem) {
        const existingIndex = this.runtimeErrors.findIndex((item) => item.id === errorItem.id);
        if (existingIndex !== -1) {
            const existing = this.runtimeErrors[existingIndex];
            const updated = {
                ...existing,
                repeatCount: existing.repeatCount + 1,
                timestamp: errorItem.timestamp || new Date().toISOString()
            };
            this.runtimeErrors.splice(existingIndex, 1);
            this.runtimeErrors.unshift(updated);
            this._emitChange();
            return { error: updated, isDuplicate: true };
        }

        this.runtimeErrors.unshift(errorItem);
        if (this.runtimeErrors.length > this.maxRuntimeErrors) {
            this.runtimeErrors.length = this.maxRuntimeErrors;
        }
        this._emitChange();
        return { error: errorItem, isDuplicate: false };
    }

    /**
     * Remove a single runtime error by its ID.
     * @param {string} errorId
     * @returns {boolean}
     */
    removeRuntimeError(errorId) {
        const index = this.runtimeErrors.findIndex((item) => item.id === errorId);
        if (index === -1) {
            return false;
        }
        this.runtimeErrors.splice(index, 1);
        this._emitChange();
        return true;
    }

    /**
     * Clear runtime error history. Real-time IDE diagnostics reflect live editor state,
     * so they remain intact unless `includeDiagnostics` is true.
     * @param {boolean} includeDiagnostics
     */
    clearRuntimeErrors(includeDiagnostics = false) {
        const hadRuntime = this.runtimeErrors.length > 0;
        const hadDiagnostics = includeDiagnostics && this.diagnosticsByFile.size > 0;
        this.runtimeErrors = [];
        if (includeDiagnostics) {
            this.diagnosticsByFile.clear();
        }
        if (hadRuntime || hadDiagnostics) {
            this._emitChange();
        }
    }

    /**
     * Return all real-time diagnostics as a flat array, errors before warnings.
     * @returns {object[]}
     */
    getDiagnosticErrors() {
        const all = [];
        for (const items of this.diagnosticsByFile.values()) {
            all.push(...items);
        }
        all.sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
        return all;
    }

    /**
     * Return runtime error session history (newest first).
     * @returns {object[]}
     */
    getRuntimeErrors() {
        return this.runtimeErrors.slice();
    }

    /**
     * Return all tracked errors (runtime + real-time diagnostics).
     * @returns {object[]}
     */
    getAllErrors() {
        return [...this.runtimeErrors, ...this.getDiagnosticErrors()];
    }

    /**
     * Find a specific error by ID across both runtime and diagnostic collections.
     * @param {string} errorId
     * @returns {object|null}
     */
    getErrorById(errorId) {
        const runtimeMatch = this.runtimeErrors.find((item) => item.id === errorId);
        if (runtimeMatch) {
            return runtimeMatch;
        }
        for (const items of this.diagnosticsByFile.values()) {
            const diagMatch = items.find((item) => item.id === errorId);
            if (diagMatch) {
                return diagMatch;
            }
        }
        return null;
    }

    /**
     * Identify whether an error record represents an HTTP/backend API error.
     * @param {object} item
     * @returns {boolean}
     */
    static isApiError(item) {
        return Boolean(
            item &&
                (item.category === 'api' ||
                    item.source === 'http-monitor' ||
                    item.source === 'http-proxy')
        );
    }

    /**
     * Build a summary snapshot used by the Error Panel and Editor Highlighter.
     * Separates code diagnostics, runtime errors, API errors, and warnings cleanly.
     * @returns {object}
     */
    getSnapshot() {
        const diagnostics = this.getDiagnosticErrors();
        const runtimeAll = this.getRuntimeErrors();
        const api = runtimeAll.filter((item) => ErrorStore.isApiError(item));
        const runtime = runtimeAll.filter((item) => !ErrorStore.isApiError(item));
        const combined = [...runtimeAll, ...diagnostics];

        let totalErrors = 0;
        let totalWarnings = 0;
        let codeErrorCount = 0;
        let runtimeErrorCount = 0;
        let apiErrorCount = 0;

        for (const item of diagnostics) {
            if (item.severity === 'error') {
                totalErrors += 1;
                codeErrorCount += 1;
            } else if (item.severity === 'warning') {
                totalWarnings += 1;
            }
        }

        for (const item of runtime) {
            if (item.severity === 'error') {
                totalErrors += 1;
                runtimeErrorCount += 1;
            } else if (item.severity === 'warning') {
                totalWarnings += 1;
            }
        }

        for (const item of api) {
            if (item.severity === 'error') {
                totalErrors += 1;
                apiErrorCount += 1;
            } else if (item.severity === 'warning') {
                totalWarnings += 1;
            }
        }

        return {
            totalErrors,
            totalWarnings,
            codeErrorCount,
            runtimeErrorCount,
            apiErrorCount,
            realTimeCount: diagnostics.length,
            runtimeCount: runtime.length,
            apiCount: api.length,
            diagnostics,
            runtime,
            api,
            all: combined
        };
    }

    _emitChange() {
        const snapshot = this.getSnapshot();
        for (const listener of this.listeners) {
            try {
                listener(snapshot);
            } catch (_error) {
                // Keep other listeners running even if one fails.
            }
        }
    }
}

function severityRank(severity) {
    if (severity === 'error') return 0;
    if (severity === 'warning') return 1;
    if (severity === 'info') return 2;
    return 3;
}

module.exports = { ErrorStore };
