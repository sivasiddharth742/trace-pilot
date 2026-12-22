'use strict';

const fs = require('fs');
const http = require('http');
const { createNormalizedError } = require('./errorModel');
const { parseTerminalOutput } = require('../parsers');
const { explainError } = require('../services/explanationService');
const { resolveSourcePath, isDependencyPath } = require('../utils/pathUtils');
const { stripAnsi, redactSecrets } = require('../utils/terminalUtils');

/**
 * Shared Universal Error Engine.
 * Both real-time IDE diagnostics and runtime terminal output pass through this
 * single engine so parsing, workspace path preference, explanations, and storage
 * stay completely consistent across every programming language.
 */
class ErrorEngine {
    /**
     * @param {object} options
     * @param {import('./errorStore').ErrorStore} options.store
     * @param {() => string[]} [options.getWorkspaceRoots]
     * @param {(filePath: string) => boolean} [options.fileExists]
     */
    constructor({ store, getWorkspaceRoots, fileExists }) {
        this.store = store;
        this.getWorkspaceRoots =
            typeof getWorkspaceRoots === 'function' ? getWorkspaceRoots : () => [];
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
     * Process raw IDE diagnostics for a single file and update the ErrorStore.
     * Diagnostics whose errors are fixed simply disappear on the next call.
     * @param {string} fileKey - Unique document URI key (e.g. uri.toString()).
     * @param {object[]} rawDiagnostics - Normalized diagnostic descriptors from DiagnosticDetector.
     */
    processDiagnosticsForFile(fileKey, rawDiagnostics) {
        if (!Array.isArray(rawDiagnostics) || rawDiagnostics.length === 0) {
            this.store.setDiagnosticsForFile(fileKey, []);
            return [];
        }

        const workspaceRoots = this.getWorkspaceRoots();
        const normalizedList = rawDiagnostics.map((diag) => {
            const pathInfo = resolveSourcePath(diag.filePath, workspaceRoots, this.fileExists);
            const enriched = explainError({
                language: diag.language,
                category: diag.category,
                errorType: diag.errorType,
                code: diag.code,
                message: diag.message,
                rawError: diag.rawError || diag.message
            });

            return createNormalizedError({
                language: diag.language,
                category: enriched.category || diag.category || 'diagnostic',
                severity: diag.severity || 'error',
                errorType: diag.errorType || enriched.errorType || 'DiagnosticError',
                code: diag.code || null,
                message: diag.message,
                explanation: enriched.explanation,
                possibleCause: enriched.possibleCause,
                suggestion: enriched.suggestion,
                filePath: pathInfo.resolvedPath,
                line: diag.line,
                column: diag.column,
                endLine: diag.endLine,
                endColumn: diag.endColumn,
                inWorkspace: pathInfo.inWorkspace,
                locations: pathInfo.resolvedPath
                    ? [
                          {
                              filePath: pathInfo.resolvedPath,
                              line: diag.line,
                              column: diag.column,
                              functionName: null,
                              inWorkspace: pathInfo.inWorkspace,
                              isDependency: isDependencyPath(pathInfo.resolvedPath),
                              isPrimary: true,
                              role: 'reported-location'
                          }
                      ]
                    : [],
                source: 'diagnostic',
                diagnosticSource: diag.diagnosticSource || null,
                rawError: diag.rawError || diag.message
            });
        });

        this.store.setDiagnosticsForFile(fileKey, normalizedList);
        return normalizedList;
    }

    /**
     * Parse raw terminal/runtime text, normalize every detected error, enrich with
     * simple explanations, prefer workspace source locations, and record them in the store.
     * @param {string} rawText
     * @param {{ languageHint?: string|null, source?: string, record?: boolean }} [options]
     * @returns {{ error: object, isDuplicate: boolean }[]}
     */
    processRuntimeOutput(rawText, options = {}) {
        const cleanText = stripAnsi(rawText);
        if (!cleanText.trim()) {
            return [];
        }

        const parsedItems = parseTerminalOutput(cleanText, {
            languageHint: options.languageHint || null
        });

        if (parsedItems.length === 0) {
            return [];
        }

        const workspaceRoots = this.getWorkspaceRoots();
        const shouldRecord = options.record !== false;
        const results = [];

        for (const parsed of parsedItems) {
            const resolvedLocations = this._resolveLocations(parsed.locations, workspaceRoots);
            const selected = this._choosePrimaryLocation(parsed, resolvedLocations, workspaceRoots);
            const explanation = explainError({
                language: parsed.language,
                category: parsed.category,
                errorType: parsed.errorType,
                code: parsed.code,
                message: parsed.message,
                rawError: parsed.rawError || cleanText
            });

            const normalized = createNormalizedError({
                language: parsed.language,
                category: explanation.category || parsed.category || 'runtime',
                severity: parsed.severity || 'error',
                errorType: parsed.errorType || explanation.errorType || 'Error',
                code: parsed.code || null,
                message: parsed.message,
                explanation: explanation.explanation,
                possibleCause: explanation.possibleCause,
                suggestion: explanation.suggestion,
                filePath: selected.filePath,
                line: selected.line,
                column: selected.column,
                inWorkspace: selected.inWorkspace,
                rootCauseLocation: selected.rootCauseLocation,
                locations: resolvedLocations,
                source: options.source || 'terminal',
                rawError: parsed.rawError || cleanText
            });

            if (shouldRecord) {
                results.push(this.store.addRuntimeError(normalized));
            } else {
                results.push({ error: normalized, isDuplicate: false });
            }
        }

        return results;
    }

    /**
     * Process a structured HTTP/backend API error event (from a framework adapter
     * or the optional local HTTP monitoring proxy).
     * Never invents source file or line numbers when metadata is unavailable.
     * @param {object} payload
     * @param {{ record?: boolean }} [options]
     * @returns {{ error: object, isDuplicate: boolean }|null}
     */
    processApiError(payload, options = {}) {
        if (!payload || typeof payload !== 'object') {
            return null;
        }

        const statusCode =
            typeof payload.statusCode === 'number' && Number.isFinite(payload.statusCode)
                ? Math.trunc(payload.statusCode)
                : null;

        // Only record actual HTTP error responses (4xx/5xx) when statusCode is supplied.
        if (statusCode !== null && statusCode < 400) {
            return null;
        }

        const workspaceRoots = this.getWorkspaceRoots();
        const method = payload.method ? String(payload.method).trim().toUpperCase() : 'HTTP';
        const endpoint = sanitizeEndpointPath(payload.endpoint || payload.path || '/');
        const language = (payload.language || 'unknown').toLowerCase();
        const framework = payload.framework ? String(payload.framework).trim().toLowerCase() : null;
        const source = payload.source === 'http-proxy' ? 'http-proxy' : 'http-monitor';

        const statusText =
            (statusCode && http.STATUS_CODES[statusCode]) ||
            payload.errorType ||
            'HTTP Error';

        const rawMessage = payload.message || payload.error || statusText;
        const cleanMessage = redactSecrets(String(rawMessage).trim()) || statusText;

        // Resolve primary / root-cause / response-handler locations safely if provided.
        const rawLocations = [];
        if (payload.filePath) {
            rawLocations.push({
                filePath: payload.filePath,
                line: payload.line ?? null,
                column: payload.column ?? null,
                functionName: payload.functionName || null,
                role: 'reported-location'
            });
        }
        if (Array.isArray(payload.locations)) {
            for (const loc of payload.locations) {
                if (loc && loc.filePath) {
                    rawLocations.push(loc);
                }
            }
        }

        const resolvedLocations = this._resolveLocations(rawLocations, workspaceRoots);
        const primary = resolvedLocations.find((loc) => loc.inWorkspace && !loc.isDependency) ||
            resolvedLocations[0] || {
                filePath: null,
                line: null,
                column: null,
                inWorkspace: false
            };

        const responseHandlerLocation =
            payload.responseHandlerLocation && payload.responseHandlerLocation.filePath
                ? (() => {
                      const info = resolveSourcePath(
                          payload.responseHandlerLocation.filePath,
                          workspaceRoots,
                          this.fileExists
                      );
                      return {
                          filePath: info.resolvedPath,
                          line: payload.responseHandlerLocation.line ?? null,
                          column: payload.responseHandlerLocation.column ?? null,
                          inWorkspace: info.inWorkspace,
                          note: payload.responseHandlerLocation.note || 'Response-producing handler'
                      };
                  })()
                : null;

        const rootCauseLocation =
            payload.rootCauseLocation && payload.rootCauseLocation.filePath
                ? (() => {
                      const info = resolveSourcePath(
                          payload.rootCauseLocation.filePath,
                          workspaceRoots,
                          this.fileExists
                      );
                      return {
                          filePath: info.resolvedPath,
                          line: payload.rootCauseLocation.line ?? null,
                          column: payload.rootCauseLocation.column ?? null,
                          inWorkspace: info.inWorkspace,
                          note: payload.rootCauseLocation.note || 'Underlying root cause'
                      };
                  })()
                : null;

        const expectedFailure =
            typeof payload.expectedFailure === 'boolean'
                ? payload.expectedFailure
                : statusCode !== null && statusCode >= 400 && statusCode < 500;

        const explanation = explainError({
            language,
            category: 'api',
            errorType: payload.errorType || statusText,
            code: statusCode ? String(statusCode) : null,
            statusCode,
            method,
            endpoint,
            message: cleanMessage,
            rawError: payload.rawError || cleanMessage
        });

        const normalized = createNormalizedError({
            language,
            category: 'api',
            severity: 'error',
            errorType: payload.errorType || statusText,
            code: statusCode ? String(statusCode) : null,
            message: cleanMessage,
            explanation: explanation.explanation,
            possibleCause: explanation.possibleCause,
            suggestion: explanation.suggestion,
            filePath: primary.filePath,
            line: primary.line,
            column: primary.column,
            inWorkspace: Boolean(primary.inWorkspace),
            rootCauseLocation,
            responseHandlerLocation,
            framework,
            method,
            endpoint,
            statusCode,
            expectedFailure,
            locations: resolvedLocations,
            source,
            rawError: redactSecrets(
                String(
                    payload.rawError ||
                        JSON.stringify(
                            {
                                method,
                                endpoint,
                                statusCode,
                                framework,
                                error: cleanMessage
                            },
                            null,
                            2
                        )
                )
            )
        });

        if (options.record === false) {
            return { error: normalized, isDuplicate: false };
        }
        return this.store.addRuntimeError(normalized);
    }

    /**
     * Resolve all candidate locations from a parser against workspace roots.
     * @param {object[]} rawLocations
     * @param {string[]} workspaceRoots
     * @returns {object[]}
     */
    _resolveLocations(rawLocations, workspaceRoots) {
        if (!Array.isArray(rawLocations) || rawLocations.length === 0) {
            return [];
        }

        return rawLocations.map((loc, index) => {
            const info = resolveSourcePath(loc.filePath, workspaceRoots, this.fileExists);
            const resolved = info.resolvedPath || loc.filePath;
            return {
                filePath: resolved,
                line: loc.line ?? null,
                column: loc.column ?? null,
                functionName: loc.functionName || null,
                inWorkspace: info.inWorkspace,
                isDependency: isDependencyPath(resolved),
                isPrimary: index === 0,
                role: loc.role || (index === 0 ? 'reported-location' : 'stack-frame')
            };
        });
    }

    /**
     * Choose the best source location to navigate to:
     * 1. Prefer verified workspace source files (non-dependency) over runtime/dependency frames.
     * 2. Fall back to the parser's reported location when no workspace frame exists.
     * 3. Keep `rootCauseLocation` separate when reported location differs from workspace frame.
     */
    _choosePrimaryLocation(parsed, resolvedLocations, workspaceRoots) {
        const directInfo = parsed.filePath
            ? resolveSourcePath(parsed.filePath, workspaceRoots, this.fileExists)
            : { resolvedPath: null, inWorkspace: false };

        const directLocation = directInfo.resolvedPath
            ? {
                  filePath: directInfo.resolvedPath,
                  line: parsed.line ?? null,
                  column: parsed.column ?? null,
                  inWorkspace: directInfo.inWorkspace,
                  isDependency: isDependencyPath(directInfo.resolvedPath)
              }
            : null;

        // First workspace file that is not inside node_modules / site-packages / vendor.
        const workspaceFrame = resolvedLocations.find(
            (loc) => loc.inWorkspace && !loc.isDependency
        );

        // If the directly reported location is already in user workspace code, use it.
        if (directLocation && directLocation.inWorkspace && !directLocation.isDependency) {
            return {
                filePath: directLocation.filePath,
                line: directLocation.line,
                column: directLocation.column,
                inWorkspace: true,
                rootCauseLocation: null
            };
        }

        // If the error originated inside a dependency/runtime frame, point the developer to
        // the nearest workspace frame while distinguishing the reported frame clearly.
        if (workspaceFrame) {
            const differsFromDirect =
                directLocation &&
                (directLocation.filePath !== workspaceFrame.filePath ||
                    directLocation.line !== workspaceFrame.line);

            // Mark the chosen workspace frame as primary so the UI can highlight it.
            for (const loc of resolvedLocations) {
                loc.isPrimary = loc === workspaceFrame;
            }

            return {
                filePath: workspaceFrame.filePath,
                line: workspaceFrame.line,
                column: workspaceFrame.column,
                inWorkspace: true,
                rootCauseLocation: differsFromDirect
                    ? {
                          filePath: directLocation.filePath,
                          line: directLocation.line,
                          column: directLocation.column,
                          note: 'Reported error location (inside dependency or runtime)'
                      }
                    : null
            };
        }

        if (directLocation) {
            return {
                filePath: directLocation.filePath,
                line: directLocation.line,
                column: directLocation.column,
                inWorkspace: directLocation.inWorkspace,
                rootCauseLocation: null
            };
        }

        if (resolvedLocations.length > 0) {
            const first = resolvedLocations[0];
            return {
                filePath: first.filePath,
                line: first.line,
                column: first.column,
                inWorkspace: first.inWorkspace,
                rootCauseLocation: null
            };
        }

        return {
            filePath: null,
            line: null,
            column: null,
            inWorkspace: false,
            rootCauseLocation: null
        };
    }
}

/**
 * Remove sensitive query parameter values from an HTTP endpoint path.
 * Never logs raw tokens, passwords, or keys embedded in URLs.
 * @param {string} rawEndpoint
 * @returns {string}
 */
function sanitizeEndpointPath(rawEndpoint) {
    if (!rawEndpoint || typeof rawEndpoint !== 'string') {
        return '/';
    }
    const trimmed = rawEndpoint.trim();
    const qIndex = trimmed.indexOf('?');
    if (qIndex === -1) {
        return trimmed || '/';
    }
    const pathname = trimmed.slice(0, qIndex) || '/';
    const query = trimmed.slice(qIndex + 1);
    const params = query.split('&').map((pair) => {
        const eqIndex = pair.indexOf('=');
        if (eqIndex === -1) {
            return pair;
        }
        const key = pair.slice(0, eqIndex);
        if (/token|key|secret|password|passwd|auth|sig|session|cookie/i.test(key)) {
            return `${key}=[REDACTED]`;
        }
        return pair;
    });
    return `${pathname}?${params.join('&')}`;
}

module.exports = { ErrorEngine, sanitizeEndpointPath };
