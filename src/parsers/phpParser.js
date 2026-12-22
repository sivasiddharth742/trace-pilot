'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches PHP CLI and runtime errors:
 *   Parse error: syntax error, unexpected token "}" in /var/www/index.php on line 14
 *   Fatal error: Uncaught Error: Call to undefined function foo() in C:\app\index.php:9
 *   Warning: Undefined variable $user in /var/www/index.php on line 6
 */
const PHP_ERROR_REGEX =
    /^(?:PHP\s+)?(Parse error|Fatal error|Warning|Notice|Deprecated|Strict Standards):\s*(.+?)\s+in\s+(.+?\.php)(?:\s+on\s+line\s+|:)(\d+)\s*$/i;

/**
 * Matches PHP stack trace lines:
 *   #0 /var/www/app.php(22): UserController->show()
 */
const PHP_FRAME_REGEX = /^#\d+\s+(.+?\.php)\((\d+)\):\s*(.+)$/;

/**
 * Parse PHP syntax, fatal, warning, and notice errors with optional stack traces.
 * @param {string} text
 * @returns {object[]}
 */
function parsePhpErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        const match = trimmed.match(PHP_ERROR_REGEX);
        if (!match) {
            continue;
        }

        const rawType = match[1].trim();
        const message = match[2].trim();
        const filePath = normalizePathString(match[3]);
        const line = toPositiveInt(match[4]);
        const isWarning = /warning|notice|deprecated|strict/i.test(rawType);
        const isParse = /parse/i.test(rawType);

        const locations = filePath
            ? [{ filePath, line, column: null, functionName: null, role: 'reported-location' }]
            : [];

        let endIndex = i;
        if (i + 1 < lines.length && /^Stack trace:/i.test(lines[i + 1].trim())) {
            endIndex = i + 1;
            for (let j = i + 2; j < lines.length; j += 1) {
                const frameMatch = lines[j].trim().match(PHP_FRAME_REGEX);
                if (frameMatch) {
                    const frameFile = normalizePathString(frameMatch[1]);
                    if (frameFile) {
                        locations.push({
                            filePath: frameFile,
                            line: toPositiveInt(frameMatch[2]),
                            column: null,
                            functionName: frameMatch[3].trim(),
                            role: 'stack-frame'
                        });
                    }
                    endIndex = j;
                    continue;
                }
                if (/^#\d+\s+\{main\}/.test(lines[j].trim()) || /^thrown in\s+/i.test(lines[j].trim())) {
                    endIndex = j;
                    continue;
                }
                break;
            }
        }

        results.push({
            language: 'php',
            category: isParse ? 'syntax' : 'runtime',
            severity: isWarning ? 'warning' : 'error',
            errorType: rawType.replace(/\s+/g, ''),
            code: null,
            message,
            filePath,
            line,
            column: null,
            locations,
            rawError: lines.slice(i, endIndex + 1).join('\n').trim()
        });

        i = endIndex;
    }

    return results;
}

module.exports = { parsePhpErrors };
