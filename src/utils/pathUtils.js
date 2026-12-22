'use strict';

const path = require('path');

/**
 * Check whether a string looks like a Windows drive path (e.g. C:\app\server.js or C:/app/server.js).
 * @param {string} value
 * @returns {boolean}
 */
function isWindowsAbsolutePath(value) {
    return /^[a-zA-Z]:[\\/]/.test(value);
}

/**
 * Check whether a string is a file:// URL.
 * @param {string} value
 * @returns {boolean}
 */
function isFileUrl(value) {
    return typeof value === 'string' && value.startsWith('file://');
}

/**
 * Convert a file:// URL into a local filesystem path without throwing on malformed input.
 * Supports both Linux (file:///home/user/app.js) and Windows (file:///C:/app/server.js).
 * @param {string} fileUrl
 * @returns {string}
 */
function fileUrlToPath(fileUrl) {
    try {
        const parsed = new URL(fileUrl);
        let pathname = decodeURIComponent(parsed.pathname);

        // Windows URLs come through as "/C:/path/to/file.js" — remove the leading slash.
        if (/^\/[a-zA-Z]:/.test(pathname)) {
            pathname = pathname.slice(1);
        }

        // Preserve UNC host names if present (file://server/share/file.js).
        if (parsed.hostname && parsed.hostname !== 'localhost') {
            return `\\\\${parsed.hostname}${pathname.replace(/\//g, '\\')}`;
        }

        return pathname;
    } catch (_error) {
        return fileUrl;
    }
}

/**
 * Normalize a raw path string into a clean, consistent format.
 * Removes surrounding quotes, strips file:// prefixes, and trims whitespace.
 * @param {string|null|undefined} rawPath
 * @returns {string|null}
 */
function normalizePathString(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') {
        return null;
    }

    let cleaned = rawPath.trim();

    // Strip matching quotes around paths from stack traces or compilers.
    if (
        (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
        (cleaned.startsWith("'") && cleaned.endsWith("'"))
    ) {
        cleaned = cleaned.slice(1, -1).trim();
    }

    // Ignore pseudo-paths emitted by Node.js or Python internals.
    if (
        !cleaned ||
        cleaned === '<anonymous>' ||
        cleaned === '<stdin>' ||
        cleaned === 'eval' ||
        cleaned === 'unknown' ||
        cleaned.startsWith('node:') ||
        cleaned.startsWith('internal/')
    ) {
        return null;
    }

    if (isFileUrl(cleaned)) {
        cleaned = fileUrlToPath(cleaned);
    }

    // Strip leading "./" or ".\" for cleaner display and matching.
    cleaned = cleaned.replace(/^\.[\\/]+/, '');

    return cleaned || null;
}

/**
 * Convert a path into forward-slash canonical form for comparison across OSes.
 * @param {string} targetPath
 * @returns {string}
 */
function toComparablePath(targetPath) {
    const normalized = targetPath.replace(/\\/g, '/').replace(/\/+$/, '');
    if (isWindowsAbsolutePath(normalized)) {
        return normalized.toLowerCase();
    }
    return normalized;
}

/**
 * Determine whether a raw path represents an absolute filesystem path on Windows or POSIX.
 * @param {string} targetPath
 * @returns {boolean}
 */
function isAbsolutePath(targetPath) {
    if (!targetPath || typeof targetPath !== 'string') {
        return false;
    }
    return (
        isWindowsAbsolutePath(targetPath) ||
        targetPath.startsWith('\\\\') ||
        targetPath.startsWith('/') ||
        path.isAbsolute(targetPath)
    );
}

/**
 * Check whether `candidatePath` is inside `rootPath`.
 * Safe across Windows (case-insensitive) and Linux/macOS (case-sensitive).
 * @param {string} candidatePath
 * @param {string} rootPath
 * @returns {boolean}
 */
function isPathInsideDirectory(candidatePath, rootPath) {
    if (!candidatePath || !rootPath) {
        return false;
    }

    const cleanCandidate = toComparablePath(candidatePath);
    const cleanRoot = toComparablePath(rootPath);

    if (cleanCandidate === cleanRoot) {
        return true;
    }

    return cleanCandidate.startsWith(`${cleanRoot}/`);
}

/**
 * Check whether a file path belongs to any of the provided workspace folder paths.
 * @param {string|null} filePath
 * @param {string[]} workspaceRoots
 * @returns {boolean}
 */
function isInWorkspace(filePath, workspaceRoots) {
    if (!filePath || !Array.isArray(workspaceRoots) || workspaceRoots.length === 0) {
        return false;
    }

    if (!isAbsolutePath(filePath)) {
        return false;
    }

    return workspaceRoots.some((root) => isPathInsideDirectory(filePath, root));
}

/**
 * Check whether a path looks like a third-party dependency directory (e.g. node_modules).
 * @param {string|null} filePath
 * @returns {boolean}
 */
function isDependencyPath(filePath) {
    if (!filePath) {
        return false;
    }
    const normalized = filePath.replace(/\\/g, '/').toLowerCase();
    return (
        normalized.includes('/node_modules/') ||
        normalized.startsWith('node_modules/') ||
        normalized.includes('/site-packages/') ||
        normalized.includes('/dist-packages/') ||
        normalized.includes('/.cargo/registry/') ||
        normalized.includes('/pkg/mod/') ||
        normalized.includes('/vendor/') ||
        normalized.includes('/usr/lib/python') ||
        normalized.includes('/program files/')
    );
}

/**
 * Resolve a raw error path against workspace roots using a caller-supplied file existence check.
 * Supports relative paths, absolute Windows/Linux paths, file:// URLs, and multi-root workspaces.
 * @param {string|null} rawPath
 * @param {string[]} workspaceRoots
 * @param {(candidate: string) => boolean} existsCheck
 * @returns {{ resolvedPath: string|null, inWorkspace: boolean, workspaceRoot: string|null }}
 */
function resolveSourcePath(rawPath, workspaceRoots, existsCheck) {
    const cleaned = normalizePathString(rawPath);
    if (!cleaned) {
        return { resolvedPath: null, inWorkspace: false, workspaceRoot: null };
    }

    const roots = Array.isArray(workspaceRoots) ? workspaceRoots : [];
    const fileExists = typeof existsCheck === 'function' ? existsCheck : () => false;

    if (isAbsolutePath(cleaned)) {
        const matchedRoot = roots.find((root) => isPathInsideDirectory(cleaned, root)) || null;
        return {
            resolvedPath: fileExists(cleaned) ? cleaned : cleaned,
            inWorkspace: Boolean(matchedRoot),
            workspaceRoot: matchedRoot
        };
    }

    // Relative path: try each workspace root in order using the root's own path style.
    for (const root of roots) {
        const candidate = isWindowsAbsolutePath(root)
            ? path.win32.resolve(root, cleaned)
            : root.startsWith('/')
              ? path.posix.resolve(root, cleaned.replace(/\\/g, '/'))
              : path.resolve(root, cleaned);
        if (fileExists(candidate)) {
            return {
                resolvedPath: candidate,
                inWorkspace: true,
                workspaceRoot: root
            };
        }
    }

    // No existing file found; return normalized relative path without claiming workspace verification.
    return {
        resolvedPath: cleaned,
        inWorkspace: false,
        workspaceRoot: null
    };
}

/**
 * Produce a short, readable path relative to the workspace when possible.
 * @param {string|null} filePath
 * @param {string[]} workspaceRoots
 * @returns {string}
 */
function toDisplayPath(filePath, workspaceRoots) {
    const cleaned = normalizePathString(filePath);
    if (!cleaned) {
        return 'Unknown location';
    }

    const roots = Array.isArray(workspaceRoots) ? workspaceRoots : [];
    const comparableFile = toComparablePath(cleaned);

    for (const root of roots) {
        const comparableRoot = toComparablePath(root);
        if (comparableFile.startsWith(`${comparableRoot}/`)) {
            return cleaned.replace(/\\/g, '/').slice(comparableRoot.length + 1);
        }
    }

    return cleaned.replace(/\\/g, '/');
}

/**
 * Return just the file name (e.g. "server.js") from a path.
 * @param {string|null} filePath
 * @returns {string}
 */
function getFileName(filePath) {
    if (!filePath) {
        return 'Unknown file';
    }
    const normalized = filePath.replace(/\\/g, '/');
    const parts = normalized.split('/');
    return parts[parts.length - 1] || normalized;
}

/**
 * Safely parse a positive 1-based line or column number. Returns null if invalid.
 * @param {string|number|null|undefined} value
 * @returns {number|null}
 */
function toPositiveInt(value) {
    if (value === null || value === undefined || value === '') {
        return null;
    }
    const num = Number.parseInt(String(value), 10);
    if (!Number.isFinite(num) || num < 1) {
        return null;
    }
    return num;
}

module.exports = {
    isWindowsAbsolutePath,
    isFileUrl,
    fileUrlToPath,
    normalizePathString,
    toComparablePath,
    isAbsolutePath,
    isPathInsideDirectory,
    isInWorkspace,
    isDependencyPath,
    resolveSourcePath,
    toDisplayPath,
    getFileName,
    toPositiveInt
};
