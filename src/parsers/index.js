'use strict';

const { parseJavaScriptErrors } = require('./javascriptParser');
const { parseTypeScriptErrors } = require('./typescriptParser');
const { parsePythonErrors } = require('./pythonParser');
const { parseJavaErrors } = require('./javaParser');
const { parseCppErrors } = require('./cppParser');
const { parseCSharpErrors } = require('./csharpParser');
const { parseGoErrors } = require('./goParser');
const { parseRustErrors } = require('./rustParser');
const { parsePhpErrors } = require('./phpParser');
const { parseGenericErrors } = require('./genericParser');

/**
 * Registry of specialized language parsers.
 * Each parser returns an array of structured error objects (or [] when unmatched).
 */
const PARSERS = [
    { language: 'python', parse: parsePythonErrors },
    { language: 'typescript', parse: parseTypeScriptErrors },
    { language: 'javascript', parse: parseJavaScriptErrors },
    { language: 'java', parse: parseJavaErrors },
    { language: 'cpp', parse: parseCppErrors },
    { language: 'csharp', parse: parseCSharpErrors },
    { language: 'go', parse: parseGoErrors },
    { language: 'rust', parse: parseRustErrors },
    { language: 'php', parse: parsePhpErrors }
];

/**
 * Build a deduplication key inside a single parsed batch so two parsers don't
 * emit the exact same error twice.
 */
function batchKey(item) {
    return [
        item.filePath || '',
        item.line ?? '',
        item.column ?? '',
        (item.errorType || '').toLowerCase(),
        (item.message || '').trim().toLowerCase()
    ].join('|');
}

/**
 * Parse raw terminal output using all relevant language parsers, falling back to
 * the generic parser only when no specialized parser recognized an error.
 * @param {string} cleanText - ANSI-stripped terminal text.
 * @param {{ languageHint?: string|null }} [options]
 * @returns {object[]}
 */
function parseTerminalOutput(cleanText, options = {}) {
    if (!cleanText || typeof cleanText !== 'string' || !cleanText.trim()) {
        return [];
    }

    const hint = options.languageHint ? String(options.languageHint).toLowerCase() : null;

    // Run the hinted parser first so ambiguous outputs prefer the active command's language.
    const orderedParsers = hint
        ? [
              ...PARSERS.filter((entry) => entry.language === hint || (hint === 'c' && entry.language === 'cpp')),
              ...PARSERS.filter((entry) => entry.language !== hint && !(hint === 'c' && entry.language === 'cpp'))
          ]
        : PARSERS;

    const collected = [];
    const seen = new Set();

    for (const entry of orderedParsers) {
        let parsed = [];
        try {
            parsed = entry.parse(cleanText);
        } catch (_error) {
            // One parser failing must never break the rest of the pipeline.
            parsed = [];
        }
        for (const item of parsed) {
            const key = batchKey(item);
            if (!seen.has(key)) {
                seen.add(key);
                collected.push(item);
            }
        }
    }

    if (collected.length > 0) {
        return collected;
    }

    return parseGenericErrors(cleanText, hint);
}

module.exports = {
    parseTerminalOutput,
    parseJavaScriptErrors,
    parseTypeScriptErrors,
    parsePythonErrors,
    parseJavaErrors,
    parseCppErrors,
    parseCSharpErrors,
    parseGoErrors,
    parseRustErrors,
    parsePhpErrors,
    parseGenericErrors
};
