'use strict';

/**
 * Regex that matches ANSI terminal escape codes (colors, cursor moves, OSC titles).
 * Used before parsing runtime errors so invisible escape sequences never break matching.
 */
const ANSI_ESCAPE_REGEX =
    // eslint-disable-next-line no-control-regex
    /(?:\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\u001B[@-Z\\-_])/g;

/**
 * Remove ANSI color and control sequences from terminal output and normalize line endings.
 * @param {string} text
 * @returns {string}
 */
function stripAnsi(text) {
    if (!text || typeof text !== 'string') {
        return '';
    }
    return text
        .replace(ANSI_ESCAPE_REGEX, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
}

/**
 * Patterns used to redact secrets before copying error context or storing raw output.
 * Keeps keys and formatting readable while hiding values.
 */
const SECRET_PATTERNS = [
    // Bearer tokens in headers or logs
    {
        pattern: /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
        replacement: '$1[REDACTED]'
    },
    // Sensitive HTTP headers if they ever appear in raw logs
    {
        pattern: /\b(authorization|cookie|set-cookie|x-api-key|x-auth-token|x-tracepilot-token)\b(\s*[:=]\s*["']?)([^\r\n"']+)/gi,
        replacement: '$1$2[REDACTED]'
    },
    // Common key=value or key: value credentials (password, secret, token, api_key, etc.)
    {
        pattern:
            /\b(api[_-]?key|secret|password|passwd|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\b(\s*[:=]\s*["']?)([^\s"',;}\]]+)/gi,
        replacement: '$1$2[REDACTED]'
    },
    // Database connection URIs with embedded passwords (e.g. postgres://user:pass@host/db)
    {
        pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi,
        replacement: '$1[REDACTED]$3'
    },
    // OpenAI / Stripe / GitHub / AWS-style well-known token prefixes
    {
        pattern: /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g,
        replacement: '[REDACTED]'
    }
];

/**
 * Redact likely secrets, tokens, passwords, and DB credentials from text.
 * @param {string} text
 * @returns {string}
 */
function redactSecrets(text) {
    if (!text || typeof text !== 'string') {
        return '';
    }
    let result = text;
    for (const entry of SECRET_PATTERNS) {
        result = result.replace(entry.pattern, entry.replacement);
    }
    return result;
}

/**
 * Guess the primary programming language from a terminal command line.
 * Returns null when the command is ambiguous (e.g. `npm run dev`).
 * @param {string} commandLine
 * @returns {string|null}
 */
function inferLanguageFromCommand(commandLine) {
    if (!commandLine || typeof commandLine !== 'string') {
        return null;
    }

    const lower = commandLine.trim().toLowerCase();

    if (/^(node|nodemon|ts-node|tsx|bun|deno)\b/.test(lower)) {
        return /\b(ts-node|tsx)\b/.test(lower) ? 'typescript' : 'javascript';
    }
    if (/^(tsc)\b/.test(lower) || /\btsc\b/.test(lower)) {
        return 'typescript';
    }
    if (/^(python|python3|py|pytest|uvicorn|gunicorn|flask|django)\b/.test(lower)) {
        return 'python';
    }
    if (/^(java|javac|mvn|gradle|\.\/gradlew)\b/.test(lower)) {
        return 'java';
    }
    if (/^(gcc|g\+\+|clang|clang\+\+|make|cmake)\b/.test(lower)) {
        return 'cpp';
    }
    if (/^(dotnet|csc|msbuild)\b/.test(lower)) {
        return 'csharp';
    }
    if (/^(go)\b/.test(lower)) {
        return 'go';
    }
    if (/^(cargo|rustc)\b/.test(lower)) {
        return 'rust';
    }
    if (/^(php|composer|artisan)\b/.test(lower)) {
        return 'php';
    }

    return null;
}

/**
 * Truncate text safely to a maximum length while preserving the start.
 * @param {string} text
 * @param {number} maxLength
 * @returns {string}
 */
function truncateText(text, maxLength) {
    if (!text || typeof text !== 'string') {
        return '';
    }
    if (text.length <= maxLength) {
        return text;
    }
    return `${text.slice(0, maxLength)}\n... [truncated ${text.length - maxLength} characters]`;
}

/**
 * A small, fixed-size text buffer for streaming terminal output.
 * Prevents runaway memory use on long-running dev servers.
 */
class BoundedTextBuffer {
    /**
     * @param {number} maxChars
     */
    constructor(maxChars = 64000) {
        this.maxChars = maxChars;
        this.chunks = [];
        this.totalChars = 0;
    }

    /**
     * Append a chunk of text, dropping oldest text if the buffer exceeds `maxChars`.
     * @param {string} text
     */
    append(text) {
        if (!text) {
            return;
        }
        this.chunks.push(text);
        this.totalChars += text.length;

        while (this.totalChars > this.maxChars && this.chunks.length > 1) {
            const removed = this.chunks.shift();
            this.totalChars -= removed.length;
        }

        if (this.totalChars > this.maxChars && this.chunks.length === 1) {
            this.chunks[0] = this.chunks[0].slice(this.chunks[0].length - this.maxChars);
            this.totalChars = this.chunks[0].length;
        }
    }

    /**
     * Return all buffered text and clear the buffer.
     * @returns {string}
     */
    flush() {
        const text = this.chunks.join('');
        this.chunks = [];
        this.totalChars = 0;
        return text;
    }

    /**
     * Check whether the buffer has any content.
     * @returns {boolean}
     */
    get isEmpty() {
        return this.totalChars === 0;
    }

    clear() {
        this.chunks = [];
        this.totalChars = 0;
    }
}

module.exports = {
    stripAnsi,
    redactSecrets,
    inferLanguageFromCommand,
    truncateText,
    BoundedTextBuffer
};
