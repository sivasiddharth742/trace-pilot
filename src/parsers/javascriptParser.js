'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches Node.js / V8 stack trace frames:
 *   at myFunction (C:\app\server.js:24:10)
 *   at Layer.handle [as handle_request] (C:\app\node_modules\express\lib\router\layer.js:95:5)
 *   at /home/user/app/server.js:24:10
 *   at async Object.handler (file:///home/user/app/server.js:12:5)
 */
const STACK_FRAME_REGEX =
    /^\s*at\s+(?:async\s+)?(?:([^\s(]+(?:\s+\[as\s+[^\]]+\])?)\s+\()?((?:file:\/\/\/|[a-zA-Z]:[\\/]|\/|\.{0,2}[\\/]|[A-Za-z0-9_.-]+[\\/])?[^():\n]+\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx)):(\d+):(\d+)\)?\s*$/;

/**
 * Matches a standard JS error header line:
 *   ReferenceError: user is not defined
 *   TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string
 *   SyntaxError: Invalid or unexpected token
 */
const JS_ERROR_HEADER_REGEX =
    /^(?:UnhandledPromiseRejection(?:Warning)?:\s*)?(SyntaxError|ReferenceError|TypeError|RangeError|URIError|EvalError|AggregateError|Error|Sequelize\w*Error|Mongo\w*Error|Prisma\w*Error|AxiosError|DatabaseError|ConnectionError)(?:\s*\[([A-Z0-9_]+)\])?:\s*(.+)$/;

/**
 * Matches Node.js source snippet header emitted before syntax/runtime errors:
 *   /path/to/app.js:12
 *   C:\path\to\app.js:12:5
 */
const NODE_HEADER_LOCATION_REGEX =
    /^((?:file:\/\/\/|[a-zA-Z]:[\\/]|\/|\.{0,2}[\\/])?[^:\n]+?\.(?:js|mjs|cjs|jsx)):(\d+)(?::(\d+))?$/;

/**
 * Matches Node.js "Cannot find module 'express'" or "ERR_MODULE_NOT_FOUND" errors.
 */
const MODULE_NOT_FOUND_REGEX = /Cannot find (?:module|package) ['"]([^'"]+)['"]/;

/**
 * Matches Node.js network/system error lines (e.g. Error: listen EADDRINUSE: address already in use :::3000).
 */
const NODE_SYS_CODE_REGEX = /\b(EADDRINUSE|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|ENOENT|EACCES|EPERM)\b/;

/**
 * Parse a single JavaScript / Node.js stack frame line.
 * @param {string} line
 * @returns {object|null}
 */
function parseStackFrame(line) {
    const match = line.match(STACK_FRAME_REGEX);
    if (!match) {
        return null;
    }

    const filePath = normalizePathString(match[2]);
    if (!filePath) {
        return null;
    }

    return {
        functionName: match[1] || null,
        filePath,
        line: toPositiveInt(match[3]),
        column: toPositiveInt(match[4]),
        role: 'stack-frame'
    };
}

/**
 * Determine the best category for a JavaScript / Node.js error.
 * @param {string} errorType
 * @param {string|null} code
 * @param {string} message
 * @returns {string}
 */
function classifyJsCategory(errorType, code, message) {
    if (errorType === 'SyntaxError') return 'syntax';
    if (/mongo|postgres|mysql|sqlite|sequelize|prisma|sql|database/i.test(`${errorType} ${message}`)) {
        return 'database';
    }
    if (code === 'ECONNREFUSED' || code === 'EADDRINUSE' || code === 'ENOTFOUND' || code === 'ETIMEDOUT') {
        return 'network';
    }
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || MODULE_NOT_FOUND_REGEX.test(message)) {
        return 'config';
    }
    return 'runtime';
}

/**
 * Extract the column position from a V8 caret marker line (e.g. "            ^").
 * @param {string[]} lines
 * @param {number} errorIndex
 * @returns {number|null}
 */
function findCaretColumn(lines, errorIndex) {
    for (let i = errorIndex - 1; i >= Math.max(0, errorIndex - 3); i -= 1) {
        if (/^\s*\^+\s*$/.test(lines[i])) {
            return lines[i].indexOf('^') + 1;
        }
    }
    return null;
}

/**
 * Parse JavaScript and Node.js runtime errors, syntax errors, and stack traces.
 * Supports multiple errors within a single terminal chunk.
 * @param {string} text
 * @returns {object[]}
 */
function parseJavaScriptErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (!trimmed) {
            continue;
        }

        // Handle "UnhandledPromiseRejection" prefix wrapper lines.
        const headerMatch = trimmed.match(JS_ERROR_HEADER_REGEX);
        if (!headerMatch) {
            continue;
        }

        const errorType = headerMatch[1];
        let code = headerMatch[2] || null;
        const message = headerMatch[3].trim();

        // Check for Node.js system error codes inside the message body.
        if (!code) {
            const sysMatch = message.match(NODE_SYS_CODE_REGEX);
            if (sysMatch) {
                code = sysMatch[1];
            }
        }
        if (!code && MODULE_NOT_FOUND_REGEX.test(message)) {
            code = 'MODULE_NOT_FOUND';
        }

        // Skip generic "Error:" lines that belong to non-JS tools (like "Error: failed to build").
        // Accept them only if they have JS stack frames, a known JS code, or a Node source header.
        const locations = [];
        let endIndex = i;

        for (let j = i + 1; j < lines.length; j += 1) {
            const nextTrimmed = lines[j].trim();
            if (!nextTrimmed) {
                break;
            }
            const frame = parseStackFrame(lines[j]);
            if (frame) {
                locations.push(frame);
                endIndex = j;
                continue;
            }
            // Stop when we reach Node metadata properties (like "code: 'MODULE_NOT_FOUND'").
            if (/^(code|errno|syscall|address|port|requireStack|fatal|sqlState|sqlMessage)\s*:/.test(nextTrimmed)) {
                if (!code && nextTrimmed.startsWith('code:')) {
                    const codeVal = nextTrimmed.match(/code:\s*['"]?([A-Z0-9_]+)['"]?/);
                    if (codeVal) {
                        code = codeVal[1];
                    }
                }
                endIndex = j;
                continue;
            }
            if (/^-\s+/.test(nextTrimmed) && lines[j - 1] && /requireStack/.test(lines[j - 1])) {
                endIndex = j;
                continue;
            }
            break;
        }

        // Look backwards up to 5 lines for Node.js source snippet header ("app.js:12").
        let headerLocation = null;
        let startIndex = i;
        for (let back = i - 1; back >= Math.max(0, i - 5); back -= 1) {
            const locMatch = lines[back].trim().match(NODE_HEADER_LOCATION_REGEX);
            if (locMatch) {
                const caretCol = findCaretColumn(lines, i);
                headerLocation = {
                    filePath: normalizePathString(locMatch[1]),
                    line: toPositiveInt(locMatch[2]),
                    column: toPositiveInt(locMatch[3]) || caretCol,
                    functionName: null,
                    role: 'reported-location'
                };
                startIndex = back;
                break;
            }
        }

        // Ignore ambiguous plain "Error:" lines without JS evidence.
        const hasJsEvidence =
            errorType !== 'Error' ||
            Boolean(headerLocation) ||
            locations.length > 0 ||
            Boolean(code) ||
            MODULE_NOT_FOUND_REGEX.test(message) ||
            /UnhandledPromiseRejection/i.test(trimmed);

        if (!hasJsEvidence) {
            continue;
        }

        if (headerLocation && headerLocation.filePath) {
            locations.unshift(headerLocation);
        }

        // Also avoid misclassifying Java or Python exceptions that look similar.
        if (locations.some((loc) => /\.(py|java|go|rs|cs|php|cpp|c)$/.test(loc.filePath || ''))) {
            continue;
        }
        // Skip standalone SyntaxError/Error lines when surrounded by a Python traceback header.
        if (locations.length === 0 && !headerLocation && /File\s+"[^"]+\.py",\s+line\s+\d+/.test(text)) {
            continue;
        }

        const primary = locations[0] || { filePath: null, line: null, column: null };
        const rawBlock = lines.slice(startIndex, endIndex + 1).join('\n').trim();

        results.push({
            language: 'javascript',
            category: classifyJsCategory(errorType, code, message),
            severity: 'error',
            errorType,
            code,
            message,
            filePath: primary.filePath,
            line: primary.line,
            column: primary.column,
            locations,
            rawError: rawBlock
        });

        i = endIndex;
    }

    return results;
}

module.exports = { parseJavaScriptErrors };
