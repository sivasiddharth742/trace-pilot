'use strict';

const crypto = require('crypto');
const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');
const { truncateText, redactSecrets } = require('../utils/terminalUtils');

const VALID_CATEGORIES = new Set([
    'syntax',
    'type',
    'compile',
    'runtime',
    'diagnostic',
    'config',
    'network',
    'database',
    'api'
]);
const VALID_SEVERITIES = new Set(['error', 'warning', 'info', 'hint']);

/**
 * Create a short, deterministic fingerprint used to deduplicate repeated errors.
 * API errors include framework, method, endpoint, and status code so distinct
 * endpoints with similar error messages remain separate entries.
 * @param {object} errorData
 * @returns {string}
 */
function buildErrorFingerprint(errorData) {
    const keyParts = [
        errorData.source || 'unknown',
        errorData.category || 'runtime',
        errorData.language || 'unknown',
        errorData.framework || '',
        errorData.method || '',
        errorData.endpoint || '',
        errorData.statusCode ?? '',
        errorData.errorType || 'Error',
        (errorData.message || '').trim().toLowerCase(),
        (errorData.filePath || '').replace(/\\/g, '/').toLowerCase(),
        errorData.line ?? '',
        errorData.column ?? ''
    ];
    return crypto.createHash('sha1').update(keyParts.join('|')).digest('hex').slice(0, 12);
}

/**
 * Create a normalized TracePilot error record.
 * Missing location values are always stored as `null` — never invented.
 * @param {object} input
 * @returns {object}
 */
function createNormalizedError(input = {}) {
    const category = VALID_CATEGORIES.has(input.category) ? input.category : 'runtime';
    const severity = VALID_SEVERITIES.has(input.severity) ? input.severity : 'error';
    const filePath = normalizePathString(input.filePath);
    const line = toPositiveInt(input.line);
    const column = toPositiveInt(input.column);
    const endLine = toPositiveInt(input.endLine);
    const endColumn = toPositiveInt(input.endColumn);

    // Keep locations safe and clean; prefer null over fabricated defaults.
    const locations = Array.isArray(input.locations)
        ? input.locations
              .map((loc) => ({
                  filePath: normalizePathString(loc.filePath),
                  line: toPositiveInt(loc.line),
                  column: toPositiveInt(loc.column),
                  functionName: loc.functionName ? String(loc.functionName).trim() : null,
                  inWorkspace: Boolean(loc.inWorkspace),
                  isDependency: Boolean(loc.isDependency),
                  isPrimary: Boolean(loc.isPrimary),
                  role: loc.role || 'stack-frame'
              }))
              .filter((loc) => loc.filePath !== null)
        : [];

    const normalized = {
        id: '',
        language: (input.language || 'unknown').toLowerCase(),
        category,
        severity,
        errorType: input.errorType ? String(input.errorType).trim() : 'Error',
        code: input.code ? String(input.code).trim() : null,
        message: input.message ? String(input.message).trim() : 'An error occurred.',
        explanation: input.explanation ? String(input.explanation).trim() : '',
        possibleCause: input.possibleCause ? String(input.possibleCause).trim() : '',
        suggestion: input.suggestion ? String(input.suggestion).trim() : '',
        filePath,
        line,
        column,
        endLine,
        endColumn,
        inWorkspace: Boolean(input.inWorkspace),
        rootCauseLocation: input.rootCauseLocation || null,
        responseHandlerLocation: input.responseHandlerLocation || null,
        // Optional HTTP / backend API metadata (null when not an API error).
        framework: input.framework ? String(input.framework).trim().toLowerCase() : null,
        method: input.method ? String(input.method).trim().toUpperCase() : null,
        endpoint: input.endpoint ? String(input.endpoint).trim() : null,
        statusCode:
            typeof input.statusCode === 'number' && Number.isFinite(input.statusCode)
                ? input.statusCode
                : null,
        expectedFailure: Boolean(input.expectedFailure),
        locations,
        source: input.source || 'terminal',
        diagnosticSource: input.diagnosticSource ? String(input.diagnosticSource).trim() : null,
        rawError: redactSecrets(truncateText(input.rawError || input.message || '', 16000)),
        timestamp: input.timestamp || new Date().toISOString(),
        repeatCount: typeof input.repeatCount === 'number' && input.repeatCount > 0 ? input.repeatCount : 1
    };

    const fingerprint = buildErrorFingerprint(normalized);
    normalized.id = input.id || `${normalized.source}-${fingerprint}`;

    return normalized;
}

module.exports = {
    buildErrorFingerprint,
    createNormalizedError
};
