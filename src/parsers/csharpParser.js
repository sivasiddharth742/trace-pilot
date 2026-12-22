'use strict';

const { normalizePathString, toPositiveInt } = require('../utils/pathUtils');

/**
 * Matches Roslyn / dotnet build diagnostics:
 *   Program.cs(12,9): error CS1002: ; expected [C:\app\MyApp.csproj]
 */
const CSHARP_COMPILER_REGEX =
    /^(.+?\.cs)\((\d+),(\d+)\):\s*(error|warning)\s+(CS\d+):\s*(.+?)(?:\s+\[[^\]]+\])?$/;

/**
 * Matches .NET runtime exception header lines:
 *   Unhandled exception. System.NullReferenceException: Object reference not set to an instance of an object.
 */
const DOTNET_EXCEPTION_REGEX =
    /^(?:Unhandled exception\.\s+)?((?:[A-Z][A-Za-z0-9_]*\.)+[A-Za-z0-9_]*(?:Exception|Error)):\s*(.+)$/;

/**
 * Matches .NET stack trace frames with file and line info:
 *   at MyApp.Program.Main(String[] args) in C:\app\Program.cs:line 18
 */
const DOTNET_FRAME_REGEX = /^\s*at\s+(.+?)\s+in\s+(.+?):line\s+(\d+)\s*$/;

/**
 * Parse C# compiler (`dotnet build`) diagnostics and .NET runtime stack traces.
 * @param {string} text
 * @returns {object[]}
 */
function parseCSharpErrors(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const lines = text.split('\n');
    const results = [];

    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();

        const compilerMatch = trimmed.match(CSHARP_COMPILER_REGEX);
        if (compilerMatch) {
            const filePath = normalizePathString(compilerMatch[1]);
            const line = toPositiveInt(compilerMatch[2]);
            const column = toPositiveInt(compilerMatch[3]);
            const severity = compilerMatch[4].toLowerCase() === 'warning' ? 'warning' : 'error';
            const code = compilerMatch[5];
            const message = compilerMatch[6].trim();

            results.push({
                language: 'csharp',
                category: 'compile',
                severity,
                errorType: `C# ${code}`,
                code,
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

        const excMatch = trimmed.match(DOTNET_EXCEPTION_REGEX);
        if (excMatch && /^System\.|^Microsoft\.|^Npgsql\.|^MySql\./.test(excMatch[1])) {
            const fullType = excMatch[1];
            const shortType = fullType.split('.').pop();
            const message = excMatch[2].trim();
            const locations = [];
            let endIndex = i;

            for (let j = i + 1; j < lines.length; j += 1) {
                const frameMatch = lines[j].match(DOTNET_FRAME_REGEX);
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
                if (/^\s*at\s+/.test(lines[j])) {
                    endIndex = j;
                    continue;
                }
                break;
            }

            const primary = locations[0] || { filePath: null, line: null, column: null };
            results.push({
                language: 'csharp',
                category: 'runtime',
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

module.exports = { parseCSharpErrors };
