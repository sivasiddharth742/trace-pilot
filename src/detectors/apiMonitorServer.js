'use strict';

const http = require('http');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 47832;
const MAX_PAYLOAD_BYTES = 64 * 1024;

/**
 * Localhost-only HTTP collector that receives structured error events from
 * optional TracePilot backend middleware (Express, FastAPI/Flask/Django,
 * PHP/Laravel, Java Spring Boot).
 *
 * Security & privacy defaults:
 *   - Binds strictly to 127.0.0.1 (never exposed to the local network).
 *   - Enforces a 64 KB maximum payload size.
 *   - Never logs incoming HTTP headers or request bodies.
 *   - Supports an optional shared token via `x-tracepilot-token`.
 */
class ApiMonitorServer {
    /**
     * @param {object} options
     * @param {import('../core/errorEngine').ErrorEngine} options.errorEngine
     * @param {() => boolean} [options.isEnabled]
     * @param {() => number} [options.getPort]
     * @param {() => string} [options.getToken]
     * @param {(errorItem: object) => void} [options.onNewApiError]
     * @param {(status: object) => void} [options.onStatusChange]
     */
    constructor({
        errorEngine,
        isEnabled,
        getPort,
        getToken,
        onNewApiError,
        onStatusChange
    }) {
        this.errorEngine = errorEngine;
        this.isEnabled = typeof isEnabled === 'function' ? isEnabled : () => true;
        this.getPort = typeof getPort === 'function' ? getPort : () => DEFAULT_PORT;
        this.getToken = typeof getToken === 'function' ? getToken : () => '';
        this.onNewApiError = typeof onNewApiError === 'function' ? onNewApiError : () => {};
        this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};

        this.server = null;
        this.sockets = new Set();
        this.status = {
            running: false,
            host: DEFAULT_HOST,
            port: null,
            error: null
        };
    }

    /**
     * Return current collector status for UI display.
     * @returns {object}
     */
    getStatus() {
        return { ...this.status };
    }

    /**
     * Start listening on 127.0.0.1 if enabled.
     * Resolves safely without crashing the extension if the port is already occupied.
     * @returns {Promise<object>}
     */
    async start() {
        if (!this.isEnabled()) {
            await this.stop();
            this._updateStatus({ running: false, port: null, error: null });
            return this.getStatus();
        }

        const desiredPort = normalizePort(this.getPort(), DEFAULT_PORT);
        if (this.server && this.status.running && this.status.port === desiredPort) {
            return this.getStatus();
        }

        await this.stop();

        const server = http.createServer((req, res) => {
            this._handleRequest(req, res);
        });

        // Track open keep-alive sockets so shutdown never hangs.
        server.on('connection', (socket) => {
            this.sockets.add(socket);
            socket.on('close', () => {
                this.sockets.delete(socket);
            });
        });

        return new Promise((resolve) => {
            server.once('error', (err) => {
                this.server = null;
                this._updateStatus({
                    running: false,
                    port: null,
                    error: err.code === 'EADDRINUSE' ? `Port ${desiredPort} is already in use` : err.message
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
                    error: null
                });
                resolve(this.getStatus());
            });
        });
    }

    /**
     * Stop the collector server and close any tracked sockets cleanly.
     * @returns {Promise<void>}
     */
    async stop() {
        const server = this.server;
        this.server = null;

        for (const socket of this.sockets) {
            try {
                socket.destroy();
            } catch (_error) {
                // Ignore already closed sockets.
            }
        }
        this.sockets.clear();

        if (!server) {
            if (this.status.running) {
                this._updateStatus({ running: false, port: null, error: null });
            }
            return;
        }

        await new Promise((resolve) => {
            server.close(() => {
                this._updateStatus({ running: false, port: null, error: null });
                resolve();
            });
        });
    }

    _handleRequest(req, res) {
        const urlPath = (req.url || '/').split('?')[0];

        if (req.method === 'GET' && urlPath === '/__tracepilot/health') {
            this._sendJson(res, 200, { ok: true, service: 'tracepilot-api-monitor' });
            return;
        }

        if (req.method !== 'POST' || urlPath !== '/__tracepilot/event') {
            this._sendJson(res, 404, { ok: false, error: 'Not found' });
            return;
        }

        if (!this.isEnabled()) {
            this._sendJson(res, 503, { ok: false, error: 'API monitoring is disabled' });
            return;
        }

        // Enforce optional shared token when configured by the user.
        const expectedToken = String(this.getToken() || '').trim();
        if (expectedToken) {
            const supplied = String(req.headers['x-tracepilot-token'] || '').trim();
            if (supplied !== expectedToken) {
                this._sendJson(res, 401, { ok: false, error: 'Invalid TracePilot monitor token' });
                return;
            }
        }

        let size = 0;
        let overflowed = false;
        const chunks = [];

        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_PAYLOAD_BYTES) {
                overflowed = true;
                chunks.length = 0;
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });

        req.on('end', () => {
            if (overflowed) {
                this._sendJson(res, 413, { ok: false, error: 'Event payload exceeds 64 KB limit' });
                return;
            }

            let payload;
            try {
                payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch (_error) {
                this._sendJson(res, 400, { ok: false, error: 'Invalid JSON payload' });
                return;
            }

            // Strip any accidental header/body fields before entering the shared engine.
            const sanitized = {
                language: payload.language,
                framework: payload.framework,
                method: payload.method,
                endpoint: payload.endpoint || payload.path,
                statusCode: typeof payload.statusCode === 'number' ? payload.statusCode : undefined,
                errorType: payload.errorType,
                message: payload.message || payload.error,
                filePath: payload.filePath || null,
                line: payload.line ?? null,
                column: payload.column ?? null,
                functionName: payload.functionName || null,
                locations: Array.isArray(payload.locations) ? payload.locations : [],
                responseHandlerLocation: payload.responseHandlerLocation || null,
                rootCauseLocation: payload.rootCauseLocation || null,
                expectedFailure:
                    typeof payload.expectedFailure === 'boolean' ? payload.expectedFailure : undefined,
                rawError: payload.rawError || null,
                source: 'http-monitor'
            };

            const result = this.errorEngine.processApiError(sanitized);
            if (!result) {
                this._sendJson(res, 200, { ok: true, recorded: false });
                return;
            }

            if (!result.isDuplicate) {
                this.onNewApiError(result.error);
            }

            this._sendJson(res, 202, {
                ok: true,
                recorded: true,
                duplicate: result.isDuplicate,
                id: result.error.id
            });
        });
    }

    _sendJson(res, statusCode, body) {
        if (res.writableEnded || res.destroyed) {
            return;
        }
        const json = JSON.stringify(body);
        res.writeHead(statusCode, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(json)
        });
        res.end(json);
    }

    _updateStatus(partial) {
        this.status = { ...this.status, ...partial };
        this.onStatusChange(this.getStatus());
    }

    dispose() {
        this.stop().catch(() => {});
    }
}

function normalizePort(value, fallback) {
    const num = Number.parseInt(String(value), 10);
    if (Number.isFinite(num) && num >= 0 && num <= 65535) {
        return num;
    }
    return fallback;
}

module.exports = {
    ApiMonitorServer,
    DEFAULT_HOST,
    DEFAULT_PORT,
    MAX_PAYLOAD_BYTES
};
