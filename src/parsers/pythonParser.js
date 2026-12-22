'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches Python traceback frame lines:
 *   File "C:\app\main.py", line 14, in process_order
 *   File "/home/user/app.py", line 3
 */
const PY_FRAME_REGEX = /^\s*File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?\s*$/;

/**
 * Matches Python exception footer lines:
 *   SyntaxError: unterminated string literal (detected at line 1)
 *   ModuleNotFoundError: No module named 'flask'
 *   ZeroDivisionError: division by zero
 */
const PY_EXCEPTION_REGEX =
    /^([A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning|Interrupt|Exit)):\s*(.*)$/;

/**
 * Parse Python tracebacks and standalone SyntaxError / IndentationError reports.
 * Python puts the most recent frame LAST, so frames are reversed for root-cause ordering.
 * @param {string} text
 * @returns {object[]}
 */
function parsePythonErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();

        const isTracebackStart = trimmed === 'Traceback (most recent call last):';
        const startsWithPyFile = PY_FRAME_REGEX.test(lines[i]);

        if (!isTracebackStart && !startsWithPyFile) {
            continue;
        }

        const startIndex = i;
        const frames = [];
        let errorType = 'PythonError';
        let message = '';
        let caretColumn = null;
        let endIndex = i;

        for (let j = isTracebackStart ? i + 1 : i; j < lines.length; j += 1) {
            const current = lines[j];
            const currentTrimmed = current.trim();

            const frameMatch = current.match(PY_FRAME_REGEX);
            if (frameMatch) {
                const filePath = normalizePathString(frameMatch[1]);
                if (filePath) {
                    frames.push({
                        filePath,
                        line: toPositiveInt(frameMatch[2]),
                        column: null,
                        functionName: frameMatch[3] ? frameMatch[3].trim() : null,
                        role: 'stack-frame'
                    });
                }
                endIndex = j;
                continue;
            }

            // Capture caret column for Python SyntaxError / IndentationError pointers.
            if (/^\s*\^+\s*$/.test(current)) {
                caretColumn = current.indexOf('^') + 1;
                endIndex = j;
                continue;
            }

            const excMatch = currentTrimmed.match(PY_EXCEPTION_REGEX);
            if (excMatch) {
                errorType = excMatch[1];
                message = excMatch[2].trim() || errorType;
                endIndex = j;
                break;
            }

            // Keep source code snippet lines belonging to the traceback block.
            if (current.startsWith('  ') || currentTrimmed === '' || currentTrimmed.startsWith('~')) {
                if (currentTrimmed === '' && frames.length > 0 && j > startIndex + 1) {
                    // Stop on blank line if no exception follows immediately.
                    const nextLine = (lines[j + 1] || '').trim();
                    if (!PY_FRAME_REGEX.test(lines[j + 1] || '') && !PY_EXCEPTION_REGEX.test(nextLine)) {
                        break;
                    }
                }
                endIndex = j;
                continue;
            }

            break;
        }

        if (!message) {
            continue;
        }

        // Python lists the call site where the exception crashed at the bottom.
        const reversedFrames = frames.slice().reverse();
        if (reversedFrames.length > 0 && caretColumn !== null) {
            reversedFrames[0].column = caretColumn;
        }

        const primary = reversedFrames[0] || { filePath: null, line: null, column: null };
        const category = /SyntaxError|IndentationError|TabError/.test(errorType)
            ? 'syntax'
            : /ModuleNotFoundError|ImportError/.test(errorType)
              ? 'config'
              : /Database|OperationalError|ProgrammingError|IntegrityError|SQL/.test(errorType)
                ? 'database'
                : 'runtime';

        results.push({
            language: 'python',
            category,
            severity: 'error',
            errorType,
            code: null,
            message,
            filePath: primary.filePath,
            line: primary.line,
            column: primary.column,
            locations: reversedFrames,
            rawError: lines.slice(startIndex, endIndex + 1).join('\n').trim()
        });

        i = endIndex;
    }

    return results;
}

module.exports = { parsePythonErrors };
