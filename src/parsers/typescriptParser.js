'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches classic tsc output format:
 *   src/index.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.
 */
const TSC_PAREN_REGEX =
    /^(.+?\.(?:ts|tsx|mts|cts|js|jsx))\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s*(.+)$/;

/**
 * Matches pretty tsc output format:
 *   src/index.ts:10:5 - error TS2322: Type 'string' is not assignable to type 'number'.
 */
const TSC_COLON_REGEX =
    /^(.+?\.(?:ts|tsx|mts|cts|js|jsx)):(\d+):(\d+)\s*-\s*(error|warning)\s+(TS\d+):\s*(.+)$/;

/**
 * Parse TypeScript compiler (`tsc`) diagnostics.
 * @param {string} text
 * @returns {object[]}
 */
function parseTypeScriptErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        const match = trimmed.match(TSC_PAREN_REGEX) || trimmed.match(TSC_COLON_REGEX);
        if (!match) {
            continue;
        }

        const filePath = normalizePathString(match[1]);
        const line = toPositiveInt(match[2]);
        const column = toPositiveInt(match[3]);
        const severity = match[4].toLowerCase() === 'warning' ? 'warning' : 'error';
        const code = match[5];
        const messageLines = [match[6].trim()];

        // Include indented continuation lines emitted by tsc for nested type mismatches.
        let endIndex = i;
        while (endIndex + 1 < lines.length && /^\s{2,}\S/.test(lines[endIndex + 1])) {
            endIndex += 1;
            messageLines.push(lines[endIndex].trim());
        }

        results.push({
            language: 'typescript',
            category: 'type',
            severity,
            errorType: `TypeScript ${code}`,
            code,
            message: messageLines.join(' '),
            filePath,
            line,
            column,
            locations: filePath
                ? [{ filePath, line, column, functionName: null, role: 'reported-location' }]
                : [],
            rawError: lines.slice(i, endIndex + 1).join('\n').trim()
        });

        i = endIndex;
    }

    return results;
}

module.exports = { parseTypeScriptErrors };
