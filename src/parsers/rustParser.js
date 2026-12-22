'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches rustc / cargo error and warning headers:
 *   error[E0425]: cannot find value `x` in this scope
 *   error: expected `;`, found `}`
 *   warning: unused variable: `count`
 */
const RUST_HEADER_REGEX = /^(error|warning)(?:\[(E\d+)\])?:\s*(.+)$/;

/**
 * Matches the source location arrow line emitted by rustc:
 *    --> src/main.rs:10:5
 */
const RUST_ARROW_REGEX = /^\s*-->\s+(.+?\.rs):(\d+):(\d+)\s*$/;

/**
 * Matches Rust runtime panic lines:
 *   thread 'main' panicked at src/main.rs:12:5:
 *   thread 'main' panicked at 'index out of bounds', src/main.rs:12:5
 */
const RUST_PANIC_NEW_REGEX = /^thread\s+'[^']+'\s+panicked\s+at\s+(.+?\.rs):(\d+):(\d+):?\s*$/;
const RUST_PANIC_OLD_REGEX =
    /^thread\s+'[^']+'\s+panicked\s+at\s+'([^']+)',\s+(.+?\.rs):(\d+):(\d+)\s*$/;

/**
 * Parse Rust compiler (`rustc` / `cargo`) diagnostics and runtime panics.
 * @param {string} text
 * @returns {object[]}
 */
function parseRustErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();

        // 1. Check modern Rust panic format (location on header, message on next line).
        const panicNew = trimmed.match(RUST_PANIC_NEW_REGEX);
        if (panicNew) {
            const filePath = normalizePathString(panicNew[1]);
            const line = toPositiveInt(panicNew[2]);
            const column = toPositiveInt(panicNew[3]);
            const nextLine = (lines[i + 1] || '').trim();
            const message = nextLine && !nextLine.startsWith('note:') ? nextLine : 'Rust thread panicked';
            const endIndex = nextLine && message === nextLine ? i + 1 : i;

            results.push({
                language: 'rust',
                category: 'runtime',
                severity: 'error',
                errorType: 'RustPanic',
                code: null,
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
            continue;
        }

        // 2. Check legacy Rust panic format.
        const panicOld = trimmed.match(RUST_PANIC_OLD_REGEX);
        if (panicOld) {
            const message = panicOld[1].trim();
            const filePath = normalizePathString(panicOld[2]);
            const line = toPositiveInt(panicOld[3]);
            const column = toPositiveInt(panicOld[4]);

            results.push({
                language: 'rust',
                category: 'runtime',
                severity: 'error',
                errorType: 'RustPanic',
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
            continue;
        }

        // 3. Check rustc / cargo compiler diagnostics.
        const headerMatch = trimmed.match(RUST_HEADER_REGEX);
        if (!headerMatch) {
            continue;
        }

        // Skip summary lines like "error: could not compile `my_app`".
        if (/^could not compile\s+/.test(headerMatch[3]) || /^aborting due to\s+/.test(headerMatch[3])) {
            continue;
        }

        const severity = headerMatch[1].toLowerCase() === 'warning' ? 'warning' : 'error';
        const code = headerMatch[2] || null;
        const message = headerMatch[3].trim();

        let location = null;
        let endIndex = i;

        for (let j = i + 1; j < Math.min(lines.length, i + 12); j += 1) {
            const arrowMatch = lines[j].match(RUST_ARROW_REGEX);
            if (arrowMatch && !location) {
                location = {
                    filePath: normalizePathString(arrowMatch[1]),
                    line: toPositiveInt(arrowMatch[2]),
                    column: toPositiveInt(arrowMatch[3]),
                    functionName: null,
                    role: 'reported-location'
                };
            }
            if (lines[j].trim() === '' && location) {
                break;
            }
            if (RUST_HEADER_REGEX.test(lines[j].trim())) {
                break;
            }
            endIndex = j;
        }

        // Only treat plain "error:" / "warning:" lines as Rust when an arrow location or E-code exists.
        if (!code && !location) {
            continue;
        }

        results.push({
            language: 'rust',
            category: 'compile',
            severity,
            errorType: code ? `Rust ${code}` : severity === 'warning' ? 'CompilerWarning' : 'CompilerError',
            code,
            message,
            filePath: location ? location.filePath : null,
            line: location ? location.line : null,
            column: location ? location.column : null,
            locations: location && location.filePath ? [location] : [],
            rawError: lines.slice(i, endIndex + 1).join('\n').trim()
        });

        i = endIndex;
    }

    return results;
}

module.exports = { parseRustErrors };
