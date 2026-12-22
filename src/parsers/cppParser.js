'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches GCC and Clang diagnostics:
 *   main.c:10:5: error: expected ';' before 'return'
 *   src/engine.cpp:42:12: fatal error: missing.h: No such file or directory
 *   app.hpp:7:3: warning: unused variable 'x' [-Wunused-variable]
 */
const GCC_CLANG_REGEX =
    /^(.+?\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx)):(\d+):(?:(\d+):)?\s*(fatal error|error|warning):\s*(.+)$/;

/**
 * Matches MSVC C/C++ compiler diagnostics:
 *   main.cpp(12,5): error C2065: 'count': undeclared identifier
 */
const MSVC_REGEX =
    /^(.+?\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx))\((\d+)(?:,(\d+))?\):\s*(fatal error|error|warning)\s+([A-Z]+\d+):\s*(.+)$/;

/**
 * Map a C/C++ file extension to a language name ('c' or 'cpp').
 * @param {string|null} filePath
 * @returns {string}
 */
function detectCOrCpp(filePath) {
    if (filePath && /\.c$/i.test(filePath)) {
        return 'c';
    }
    return 'cpp';
}

/**
 * Parse GCC, Clang, and MSVC compiler errors/warnings for C and C++.
 * @param {string} text
 * @returns {object[]}
 */
function parseCppErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        let match = trimmed.match(GCC_CLANG_REGEX);
        let isMsvc = false;

        if (!match) {
            match = trimmed.match(MSVC_REGEX);
            isMsvc = Boolean(match);
        }

        if (!match) {
            continue;
        }

        const filePath = normalizePathString(match[1]);
        const line = toPositiveInt(match[2]);
        const column = toPositiveInt(match[3]);
        const severityRaw = match[4].toLowerCase();
        const code = isMsvc ? match[5] : null;
        const message = (isMsvc ? match[6] : match[5]).trim();
        const severity = severityRaw === 'warning' ? 'warning' : 'error';

        // Include optional source/caret lines directly below GCC/Clang output.
        let endIndex = i;
        if (!isMsvc && i + 1 < lines.length && /^\s*\d*\s*\|/.test(lines[i + 1])) {
            endIndex += 1;
            if (endIndex + 1 < lines.length && /^\s*\|.*[\^~]/.test(lines[endIndex + 1])) {
                endIndex += 1;
            }
        }

        results.push({
            language: detectCOrCpp(filePath),
            category: 'compile',
            severity,
            errorType: severity === 'warning' ? 'CompilerWarning' : 'CompilerError',
            code,
            message,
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

module.exports = { parseCppErrors };
