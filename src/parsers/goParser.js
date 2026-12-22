'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches Go compiler errors:
 *   ./main.go:12:5: undefined: userName
 *   src/server.go:8:2: syntax error: unexpected newline, expecting comma or )
 */
const GO_COMPILER_REGEX = /^(.+?\.go):(\d+):(?:(\d+):)?\s*(.+)$/;

/**
 * Matches Go panic header lines:
 *   panic: runtime error: invalid memory address or nil pointer dereference
 */
const GO_PANIC_REGEX = /^panic:\s*(.+)$/;

/**
 * Matches Go stack trace file lines:
 *   \t/home/user/app/main.go:15 +0x3a
 *   \tC:/app/main.go:15
 */
const GO_FRAME_REGEX = /^\s+(.+?\.go):(\d+)(?:\s+\+0x[0-9a-f]+)?\s*$/i;

/**
 * Parse Go compiler diagnostics and runtime panics.
 * @param {string} text
 * @returns {object[]}
 */
function parseGoErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();

        // 1. Go runtime panic with stack trace.
        const panicMatch = trimmed.match(GO_PANIC_REGEX);
        if (panicMatch) {
            const message = panicMatch[1].trim();
            const locations = [];
            let endIndex = i;

            for (let j = i + 1; j < lines.length; j += 1) {
                const frameMatch = lines[j].match(GO_FRAME_REGEX);
                if (frameMatch) {
                    const filePath = normalizePathString(frameMatch[1]);
                    const prevLine = (lines[j - 1] || '').trim();
                    const fnName = prevLine && !prevLine.startsWith('goroutine') ? prevLine : null;
                    if (filePath) {
                        locations.push({
                            filePath,
                            line: toPositiveInt(frameMatch[2]),
                            column: null,
                            functionName: fnName,
                            role: 'stack-frame'
                        });
                    }
                    endIndex = j;
                    continue;
                }
                if (
                    lines[j].trim() === '' ||
                    /^goroutine\s+\d+/.test(lines[j].trim()) ||
                    /^\[signal/.test(lines[j].trim()) ||
                    /^[a-zA-Z0-9_./()-]+\(.*\)$/.test(lines[j].trim()) ||
                    lines[j].trim().startsWith('created by ')
                ) {
                    endIndex = j;
                    continue;
                }
                break;
            }

            const primary = locations[0] || { filePath: null, line: null, column: null };
            results.push({
                language: 'go',
                category: 'runtime',
                severity: 'error',
                errorType: 'GoPanic',
                code: null,
                message,
                filePath: primary.filePath,
                line: primary.line,
                column: null,
                locations,
                rawError: lines.slice(i, endIndex + 1).join('\n').trim()
            });

            i = endIndex;
            continue;
        }

        // 2. Go compiler error.
        const compMatch = trimmed.match(GO_COMPILER_REGEX);
        if (compMatch) {
            const filePath = normalizePathString(compMatch[1]);
            const line = toPositiveInt(compMatch[2]);
            const column = toPositiveInt(compMatch[3]);
            const message = compMatch[4].trim();

            // Skip plain stack frame suffixes like "main.go:15 +0x3a".
            if (/^\+0x[0-9a-f]+$/i.test(message)) {
                continue;
            }

            const isSyntax = message.toLowerCase().includes('syntax error');
            results.push({
                language: 'go',
                category: isSyntax ? 'syntax' : 'compile',
                severity: 'error',
                errorType: isSyntax ? 'SyntaxError' : 'CompilerError',
                code: null,
                message,
                filePath,
                line,
                column,
                locations: filePath
                    ? [{ filePath, line, column, functionName: null, role: 'reported-location' }]
                    : [],
                rawError: trimmed
            });
        }
    }

    return results;
}

module.exports = { parseGoErrors };
