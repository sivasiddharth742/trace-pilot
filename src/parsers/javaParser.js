'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches javac compiler errors and warnings:
 *   Main.java:12: error: ';' expected
 *   src/App.java:5: warning: [unchecked] unchecked cast
 */
const JAVAC_REGEX = /^(.+?\.java):(\d+):\s*(error|warning):\s*(.+)$/;

/**
 * Matches Java runtime exception header lines:
 *   Exception in thread "main" java.lang.NullPointerException: Cannot invoke ...
 *   java.lang.ArrayIndexOutOfBoundsException: Index 5 out of bounds
 */
const JAVA_EXCEPTION_REGEX =
    /^(?:Exception in thread "[^"]+"\s+)?((?:[a-z_][a-z0-9_]*\.)+[A-Za-z0-9_]*(?:Exception|Error))(?::\s*(.*))?$/;

/**
 * Matches Java stack trace frame lines:
 *   at com.example.Main.main(Main.java:15)
 */
const JAVA_FRAME_REGEX = /^\s*at\s+([^(]+)\(([^():]+):(\d+)\)\s*$/;

/**
 * Parse Java compiler (`javac`) errors and JVM runtime stack traces.
 * @param {string} text
 * @returns {object[]}
 */
function parseJavaErrors(text) {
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

        // 1. Check javac compilation diagnostic format.
        const javacMatch = trimmed.match(JAVAC_REGEX);
        if (javacMatch) {
            const filePath = normalizePathString(javacMatch[1]);
            const line = toPositiveInt(javacMatch[2]);
            const severity = javacMatch[3].toLowerCase() === 'warning' ? 'warning' : 'error';
            const message = javacMatch[4].trim();
            let column = null;
            let endIndex = i;

            // javac prints the source line followed by a caret line indicating the column.
            if (i + 2 < lines.length && /^\s*\^+\s*$/.test(lines[i + 2])) {
                column = lines[i + 2].indexOf('^') + 1;
                endIndex = i + 2;
            }

            results.push({
                language: 'java',
                category: 'compile',
                severity,
                errorType: severity === 'warning' ? 'CompilerWarning' : 'CompilerError',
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

        // 2. Check JVM runtime exception + stack trace format.
        const excMatch = trimmed.match(JAVA_EXCEPTION_REGEX);
        if (excMatch) {
            const fullClass = excMatch[1];
            const shortType = fullClass.split('.').pop();
            const message = (excMatch[2] || fullClass).trim();
            const locations = [];
            let endIndex = i;

            for (let j = i + 1; j < lines.length; j += 1) {
                const frameMatch = lines[j].match(JAVA_FRAME_REGEX);
                if (frameMatch) {
                    const filePath = normalizePathString(frameMatch[2]);
                    if (filePath) {
                        locations.push({
                            filePath,
                            line: toPositiveInt(frameMatch[3]),
                            column: null,
                            functionName: frameMatch[1].trim(),
                            role: 'stack-frame'
                        });
                    }
                    endIndex = j;
                    continue;
                }
                if (/^\s*\.\.\.\s*\d+\s+more/.test(lines[j])) {
                    endIndex = j;
                    continue;
                }
                break;
            }

            const primary = locations[0] || { filePath: null, line: null, column: null };
            const category = /SQL/.test(fullClass) ? 'database' : 'runtime';

            results.push({
                language: 'java',
                category,
                severity: 'error',
                errorType: shortType,
                code: null,
                message,
                filePath: primary.filePath,
                line: primary.line,
                column: null,
                locations,
                rawError: lines.slice(i, endIndex + 1).join('\n').trim()
            });

            i = endIndex;
        }
    }

    return results;
}

module.exports = { parseJavaErrors };
