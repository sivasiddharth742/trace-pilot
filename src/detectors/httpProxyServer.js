'use strict';

const http = require('http');
const { URL } = require('url');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PROXY_PORT = 47833;
const DEFAULT_MAX_CAPTURE_BYTES = 64 * 1024;

/**
 * Optional, language-independent localhost HTTP monitoring proxy.
 * Only runs when the developer explicitly enables it and sets a target URL
 * (for example: http://127.0.0.1:3000) and routes requests through the proxy.
 *
 * Security & privacy guarantees:
 *   - Localhost-only (127.0.0.1) — never intercepts external or unrelated traffic.
 *   - Plain HTTP only — no TLS interception and no certificate installation.
 *   - Never logs request bodies or sensitive headers (Authorization, Cookie, etc.).
 *   - Caps inspected error-response body buffers at `maxCaptureBytes` (default 64 KB)
 *     while streaming the unmodified response straight back to the client.
 *   - Cannot know exact backend source file/line without a framework adapter.
 */
class HttpProxyServer {
    /**
     * @param {object} options
     * @param {import('../core/errorEngine').ErrorEngine} options.errorEngine
     * @param {() => string} [options.getTargetUrl]
     * @param {() => number} [options.getPort]
     * @param {() => number} [options.getMaxCaptureBytes]
     * @param {(errorItem: object) => void} [options.onNewApiError]
     * @param {(status: object) => void} [options.onStatusChange]
     */
    constructor({
        errorEngine,
        getTargetUrl,
        getPort,
        getMaxCaptureBytes,
        onNewApiError,
        onStatusChange
    }) {
        this.errorEngine = errorEngine;
        this.getTargetUrl = typeof getTargetUrl === 'function' ? getTargetUrl : () => '';
        this.getPort = typeof getPort === 'function' ? getPort : () => DEFAULT_PROXY_PORT;
        this.getMaxCaptureBytes =
            typeof getMaxCaptureBytes === 'function'
                ? getMaxCaptureBytes
                : () => DEFAULT_MAX_CAPTURE_BYTES;
        this.onNewApiError = typeof onNewApiError === 'function' ? onNewApiError : () => {};
        this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};

        this.server = null;
        this.sockets = new Set();
        this.status = {
            running: false,
            host: DEFAULT_HOST,
            port: null,
            targetUrl: null,
            error: null
        };
    }

    getStatus() {
        return { ...this.status };
    }

    /**
     * Start forwarding HTTP requests from 127.0.0.1:<proxyPort> to `targetUrl`.
     * Refuses non-HTTP URLs and refuses non-loopback targets unless explicitly HTTP.
     * @param {string} [overrideTargetUrl]
     * @returns {Promise<object>}
     */
    async start(overrideTargetUrl) {
        const rawTarget = String(overrideTargetUrl || this.getTargetUrl() || '').trim();
        if (!rawTarget) {
            await this.stop();
            this._updateStatus({
                running: false,
                port: null,
                targetUrl: null,
                error: 'Proxy target URL is not configured.'
            });
            return this.getStatus();
        }

        let target;
        try {
            target = new URL(rawTarget);
        } catch (_error) {
            this._updateStatus({
                running: false,
                port: null,
                targetUrl: rawTarget,
                error: `Invalid target URL: ${rawTarget}`
            });
            return this.getStatus();
        }

        if (target.protocol !== 'http:') {
            this._updateStatus({
                running: false,
                port: null,
                targetUrl: rawTarget,
                error: 'Only plain http:// targets are supported (no TLS interception).'
            });
            return this.getStatus();
        }

        await this.stop();

        const desiredPort = normalizePort(this.getPort(), DEFAULT_PROXY_PORT);
        const server = http.createServer((clientReq, clientRes) => {
            this._forwardRequest(target, clientReq, clientRes);
        });

        server.on('connection', (socket) => {
            this.sockets.add(socket);
            socket.on('close', () => this.sockets.delete(socket));
        });

        return new Promise((resolve) => {
            server.once('error', (err) => {
                this.server = null;
                this._updateStatus({
                    running: false,
                    port: null,
                    targetUrl: target.origin,
                    error: err.code === 'EADDRINUSE' ? `Proxy port ${desiredPort} is already in use` : err.message
                });
                resolve(this.getStatus());
            });

            server.listen(desiredPort, DEFAULT_HOST, () => {
                this.server = server;
                const addr = server.address();
                const boundPort = addr && typeof addr === 'object' ? addr.port : desiredPort;
                this._updateStatus({
                    running: true,
                    host: DEFAULT_HOST,
                    port: boundPort,
                    targetUrl: target.origin,
                    error: null
                });
                resolve(this.getStatus());
            });
        });
    }

    async stop() {
        const server = this.server;
        this.server = null;

        for (const socket of this.sockets) {
            try {
                socket.destroy();
            } catch (_error) {
                // Ignore closed sockets.
            }
        }
        this.sockets.clear();

        if (!server) {
            if (this.status.running) {
                this._updateStatus({ running: false, port: null, targetUrl: null, error: null });
            }
            return;
        }

        await new Promise((resolve) => {
            server.close(() => {
                this._updateStatus({ running: false, port: null, targetUrl: null, error: null });
                resolve();
            });
        });
    }

    _forwardRequest(target, clientReq, clientRes) {
        const maxCaptureBytes = Math.max(1024, Math.min(256 * 1024, this.getMaxCaptureBytes()));
        const requestPath = clientReq.url || '/';
        const targetPort = target.port ? Number(target.port) : 80;

        // Forward headers intact to the backend, but never store or log them.
        const forwardHeaders = { ...clientReq.headers, host: target.host };

        const upstreamReq = http.request(
            {
                protocol: target.protocol,
                hostname: target.hostname,
                port: targetPort,
                method: clientReq.method,
                path: requestPath,
                headers: forwardHeaders
            },
            (upstreamRes) => {
                const statusCode = upstreamRes.statusCode || 200;
                const isError = statusCode >= 400;
                const capturedChunks = [];
                let capturedBytes = 0;

                // Relay status and headers untouched back to Postman / browser / frontend.
                clientRes.writeHead(statusCode, upstreamRes.headers);

                upstreamRes.on('data', (chunk) => {
                    clientRes.write(chunk);
                    if (isError && capturedBytes < maxCaptureBytes) {
                        const remaining = maxCaptureBytes - capturedBytes;
                        capturedChunks.push(
                            chunk.length <= remaining ? chunk : chunk.subarray(0, remaining)
                        );
                        capturedBytes += Math.min(chunk.length, remaining);
                    }
                });

                upstreamRes.on('end', () => {
                    clientRes.end();
                    if (!isError) {
                        return;
                    }
                    const bodyText = Buffer.concat(capturedChunks).toString('utf8');
                    const message = extractErrorMessage(bodyText, upstreamRes.headers['content-type'], statusCode);
                    const result = this.errorEngine.processApiError({
                        source: 'http-proxy',
                        language: 'unknown',
                        framework: 'proxy',
                        method: clientReq.method,
                        endpoint: requestPath,
                        statusCode,
                        message,
                        filePath: null,
                        line: null,
                        column: null,
                        rawError: bodyText || `HTTP ${statusCode} ${http.STATUS_CODES[statusCode] || ''}`
                    });
                    if (result && !result.isDuplicate) {
                        this.onNewApiError(result.error);
                    }
                });
            }
        );

        upstreamReq.on('error', (err) => {
            if (!clientRes.headersSent) {
                const body = JSON.stringify({
                    success: false,
                    error: `TracePilot proxy could not reach ${target.origin}: ${err.message}`
                });
                clientRes.writeHead(502, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Length': Buffer.byteLength(body)
                });
                clientRes.end(body);
            } else {
                clientRes.end();
            }
            const result = this.errorEngine.processApiError({
                source: 'http-proxy',
                language: 'unknown',
                framework: 'proxy',
                method: clientReq.method,
                endpoint: requestPath,
                statusCode: 502,
                errorType: 'Bad Gateway',
                message: `Could not reach backend at ${target.origin}: ${err.message}`,
                filePath: null,
                line: null,
                column: null,
                rawError: err.stack || err.message
            });
            if (result && !result.isDuplicate) {
                this.onNewApiError(result.error);
            }
        });

        // Stream request body straight through without buffering or logging it.
        clientReq.pipe(upstreamReq);
    }

    _updateStatus(partial) {
        this.status = { ...this.status, ...partial };
        this.onStatusChange(this.getStatus());
    }

    dispose() {
        this.stop().catch(() => {});
    }
}

/**
 * Extract a concise error message from common JSON or text API error responses.
 * @param {string} bodyText
 * @param {string|undefined} contentType
 * @param {number} statusCode
 * @returns {string}
 */
function extractErrorMessage(bodyText, contentType, statusCode) {
    const trimmed = (bodyText || '').trim();
    if (!trimmed) {
        return http.STATUS_CODES[statusCode] || `HTTP ${statusCode}`;
    }

    if ((contentType && contentType.includes('json')) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object') {
                if (typeof parsed.error === 'string' && parsed.error.trim()) {
                    return parsed.error.trim();
                }
                if (typeof parsed.message === 'string' && parsed.message.trim()) {
                    return parsed.message.trim();
                }
                if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
                    return parsed.detail.trim();
                }
                if (Array.isArray(parsed.detail) && parsed.detail.length > 0) {
                    const first = parsed.detail[0];
                    if (first && first.msg) {
                        return String(first.msg);
                    }
                }
                if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
                    return parsed.error.message.trim();
                }
            }
        } catch (_error) {
            // Fall through to plain-text slice.
        }
    }

    return trimmed.slice(0, 300);
}

function normalizePort(value, fallback) {
    const num = Number.parseInt(String(value), 10);
    if (Number.isFinite(num) && num >= 0 && num <= 65535) {
        return num;
    }
    return fallback;
}

module.exports = {
    HttpProxyServer,
    extractErrorMessage,
    DEFAULT_HOST,
    DEFAULT_PROXY_PORT,
    DEFAULT_MAX_CAPTURE_BYTES
};
