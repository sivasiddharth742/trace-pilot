'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches lines that clearly signal an error or failure even for unknown languages/frameworks.
 */
const GENERIC_ERROR_SIGNAL_REGEX =
    /\b(fatal|exception|panic|traceback|error|failed|eaddrinuse|econnrefused|enoent|permission denied|unauthorized|sqlstate|missing environment variable|env(?:ironment)?\s+var(?:iable)?.*(?:missing|not set|undefined))\b/i;

/**
 * Extracts a conservative file:line(:col) reference from a line when clearly formatted.
 * Ignores URLs (http://, https://) and timestamps (12:30:45).
 */
const GENERIC_LOCATION_REGEX =
    /((?:file:\/\/\/|[a-zA-Z]:[\\/]|\/|\.{0,2}[\\/])?[A-Za-z0-9_.\-/\\]+\.[A-Za-z0-9]{1,8}):(\d+)(?::(\d+))?/;

/**
 * Parse unknown error formats safely without inventing file locations or false positives.
 * @param {string} text
 * @param {string|null} [languageHint]
 * @returns {object[]}
 */
function parseGenericErrors(text, languageHint = null) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];
    const matchedLines = [];

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
            continue;
        }
        // Skip noisy shell prompts or "0 errors" success lines.
        if (/\b0\s+errors?\b/i.test(line) || /\bfound\s+0\s+errors?\b/i.test(line)) {
            continue;
        }
        if (GENERIC_ERROR_SIGNAL_REGEX.test(line)) {
            matchedLines.push(line);
        }
    }

    if (matchedLines.length === 0) {
        return [];
    }

    const primaryLine = matchedLines[0];
    let location = null;

    // Look for a trustworthy source location inside the matched lines (ignoring HTTP URLs).
    for (const candidate of matchedLines) {
        const withoutUrls = candidate.replace(/https?:\/\/\S+/gi, '');
        const locMatch = withoutUrls.match(GENERIC_LOCATION_REGEX);
        if (locMatch) {
            const cleanedPath = normalizePathString(locMatch[1]);
            // Avoid matching version strings like "v1.2.3:80".
            if (cleanedPath && !/^[vV]?\d+\.\d+/.test(cleanedPath)) {
                location = {
                    filePath: cleanedPath,
                    line: toPositiveInt(locMatch[2]),
                    column: toPositiveInt(locMatch[3]),
                    functionName: null,
                    role: 'reported-location'
                };
                break;
            }
        }
    }

    const codeMatch = primaryLine.match(
        /\b(EADDRINUSE|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|ENOENT|EACCES|SQLSTATE\[[^\]]+\])\b/i
    );

    const category = /EADDRINUSE|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i.test(primaryLine)
        ? 'network'
        : /SQL|database|postgres|mysql|mongo|sqlite|redis/i.test(primaryLine)
          ? 'database'
          : /environment variable|env var/i.test(primaryLine)
            ? 'config'
            : 'runtime';

    results.push({
        language: languageHint || 'unknown',
        category,
        severity: /^warning\b/i.test(primaryLine) ? 'warning' : 'error',
        errorType: codeMatch ? codeMatch[1].toUpperCase() : 'Error',
        code: codeMatch ? codeMatch[1].toUpperCase() : null,
        message: primaryLine,
        filePath: location ? location.filePath : null,
        line: location ? location.line : null,
        column: location ? location.column : null,
        locations: location ? [location] : [],
        rawError: text.trim()
    });

    return results;
}

module.exports = { parseGenericErrors };
