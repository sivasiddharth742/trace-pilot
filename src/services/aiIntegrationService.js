'use strict';

const fs = require('fs');
const { redactSecrets, truncateText } = require('../utils/terminalUtils');

/**
 * Optional AI assistant integration layer.
 * Never sends source code or error data externally on its own.
 * Formats a clean, redacted error context that developers can copy and paste into
 * whichever AI assistant they already use inside their IDE.
 */

/**
 * Read a small snippet around the error line (up to 7 lines) if the file exists locally.
 * Redacts likely secrets before returning.
 * @param {string|null} filePath
 * @param {number|null} line
 * @returns {string|null}
 */
function readSafeSourceSnippet(filePath, line) {
    if (!filePath || !line || line < 1) {
        return null;
    }
    try {
        if (!fs.existsSync(filePath)) {
            return null;
        }
        const stats = fs.statSync(filePath);
        // Never read huge files just to build a snippet.
        if (stats.size > 512 * 1024) {
            return null;
        }
        const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
        const start = Math.max(0, line - 4);
        const end = Math.min(lines.length, line + 3);
        const snippet = lines
            .slice(start, end)
            .map((content, offset) => {
                const currentLine = start + offset + 1;
                const marker = currentLine === line ? '>' : ' ';
                return `${marker} ${String(currentLine).padStart(4, ' ')} | ${content}`;
            })
            .join('\n');
        return redactSecrets(truncateText(snippet, 2000));
    } catch (_error) {
        return null;
    }
}

/**
 * Build a structured, human-readable markdown context block for an AI assistant.
 * @param {object} errorItem
 * @param {{ includeSnippet?: boolean }} [options]
 * @returns {string}
 */
function buildErrorContextText(errorItem, options = {}) {
    if (!errorItem) {
        return '';
    }

    const locationText = errorItem.filePath
        ? `${errorItem.filePath}${errorItem.line ? `:${errorItem.line}` : ''}${
              errorItem.column ? `:${errorItem.column}` : ''
          }`
        : 'Unknown location';

    const sections = [
        '### TracePilot Error Context',
        `- **Language:** ${errorItem.language}`,
        `- **Category:** ${errorItem.category}`,
        `- **Type:** ${errorItem.errorType}`,
        `- **Location:** ${locationText}`,
        `- **Message:** ${redactSecrets(errorItem.message)}`
    ];

    if (errorItem.explanation) {
        sections.push(`\n**Simple Explanation:**\n${errorItem.explanation}`);
    }
    if (errorItem.possibleCause) {
        sections.push(`\n**Possible Cause:**\n${errorItem.possibleCause}`);
    }
    if (errorItem.suggestion) {
        sections.push(`\n**Suggested Fix:**\n${errorItem.suggestion}`);
    }

    if (options.includeSnippet !== false && errorItem.inWorkspace) {
        const snippet = readSafeSourceSnippet(errorItem.filePath, errorItem.line);
        if (snippet) {
            sections.push(`\n**Relevant Code Snippet:**\n\`\`\`${errorItem.language || ''}\n${snippet}\n\`\`\``);
        }
    }

    if (errorItem.rawError) {
        sections.push(
            `\n**Original Error / Stack Trace:**\n\`\`\`text\n${redactSecrets(
                truncateText(errorItem.rawError, 4000)
            )}\n\`\`\``
        );
    }

    return sections.join('\n');
}

/**
 * Copy redacted error context to the clipboard so the user can paste it into
 * their preferred AI assistant.
 * @param {typeof import('vscode')} vscode
 * @param {object} errorItem
 * @returns {Promise<boolean>}
 */
async function copyErrorContext(vscode, errorItem) {
    const contextText = buildErrorContextText(errorItem, { includeSnippet: true });
    if (!contextText) {
        return false;
    }
    await vscode.env.clipboard.writeText(contextText);
    vscode.window.showInformationMessage(
        'TracePilot: Error context copied to clipboard (secrets redacted). Paste it into your AI assistant when ready.'
    );
    return true;
}

module.exports = {
    readSafeSourceSnippet,
    buildErrorContextText,
    copyErrorContext
};
