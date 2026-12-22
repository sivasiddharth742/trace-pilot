'use strict';

const http = require('http');
const { URL } = require('url');

const DEFAULT_COLLECTOR_URL = 'http://127.0.0.1:47832/__tracepilot/event';

/**
 * TracePilot Express middleware (zero external dependencies).
 *
 * Captures handled HTTP error responses (status >= 400) — including Fishley-style
 * JSON responses such as:
 *   { "success": false, "error": "Unauthorized: Firebase ID token has expired." }
 * even when no exception is thrown and nothing is printed to the terminal.
 *
 * Does NOT modify business logic, status codes, or response payloads.
 * Does NOT log request bodies, Authorization headers, or cookies.
 *
 * Usage:
 *   const { tracepilotExpress, tracepilotExpressErrorHandler } = require('./tracepilotExpress');
 *   app.use(tracepilotExpress());
 *   // ... your routes ...
 *   app.use(tracepilotExpressErrorHandler()); // optional, before your final error handler
 *
 * @param {object} [options]
 * @param {string} [options.collectorUrl]
 * @param {string} [options.token]
 * @param {boolean} [options.enabled]
 * @param {boolean} [options.captureHandlerLocation]
 */
function tracepilotExpress(options = {}) {
    const collectorUrl = options.collectorUrl || process.env.TRACEPILOT_URL || DEFAULT_COLLECTOR_URL;
    const token = options.token || process.env.TRACEPILOT_TOKEN || '';
    const enabled = options.enabled !== undefined ? Boolean(options.enabled) : true;
    const captureHandlerLocation = options.captureHandlerLocation !== false;

    return function tracepilotMiddleware(req, res, next) {
        if (!enabled) {
            return next();
        }

        let capturedBody = null;
        let handlerLocation = null;

        const originalJson = res.json.bind(res);
        res.json = function wrappedJson(body) {
            if (res.statusCode >= 400) {
                capturedBody = body;
                if (captureHandlerLocation) {
                    handlerLocation = captureCallerFrame();
                }
            }
            return originalJson(body);
        };

        const originalSend = res.send.bind(res);
        res.send = function wrappedSend(body) {
            if (res.statusCode >= 400 && capturedBody === null) {
                capturedBody = body;
                if (captureHandlerLocation) {
                    handlerLocation = captureCallerFrame();
                }
            }
            return originalSend(body);
        };

        res.once('finish', () => {
            if (res.statusCode < 400) {
                return;
            }
            // Skip duplicate emission when the error handler already reported this response.
            if (res.locals && res.locals.__tracepilotReported) {
                return;
            }

            const message = extractMessage(capturedBody, res.statusCode);
            const event = {
                language: 'javascript',
                framework: 'express',
                method: req.method,
                endpoint: req.originalUrl || req.url || '/',
                statusCode: res.statusCode,
                errorType: http.STATUS_CODES[res.statusCode] || `HTTP ${res.statusCode}`,
                message,
                filePath: handlerLocation ? handlerLocation.filePath : null,
                line: handlerLocation ? handlerLocation.line : null,
                column: handlerLocation ? handlerLocation.column : null,
                responseHandlerLocation: handlerLocation
                    ? {
                          filePath: handlerLocation.filePath,
                          line: handlerLocation.line,
                          column: handlerLocation.column,
                          note: 'Handler line where the error response was sent'
                      }
                    : null,
                expectedFailure: res.statusCode >= 400 && res.statusCode < 500,
                rawError: safeStringifyBody(capturedBody, req.method, req.originalUrl || req.url, res.statusCode)
            };

            sendEvent(collectorUrl, token, event);
        });

        return next();
    };
}

/**
 * Optional Express error-handling middleware (err, req, res, next).
 * Extracts the first non-dependency stack frame from `err.stack` and passes the
 * error straight through to the next handler unchanged.
 */
function tracepilotExpressErrorHandler(options = {}) {
    const collectorUrl = options.collectorUrl || process.env.TRACEPILOT_URL || DEFAULT_COLLECTOR_URL;
    const token = options.token || process.env.TRACEPILOT_TOKEN || '';
    const enabled = options.enabled !== undefined ? Boolean(options.enabled) : true;

    return function tracepilotErrorMiddleware(err, req, res, next) {
        if (!enabled || !err) {
            return next(err);
        }

        const statusCode =
            typeof err.statusCode === 'number'
                ? err.statusCode
                : typeof err.status === 'number'
                  ? err.status
                  : 500;

        if (res.locals) {
            res.locals.__tracepilotReported = true;
        }

        const stackFrame = extractFirstAppFrame(err.stack);
        sendEvent(collectorUrl, token, {
            language: 'javascript',
            framework: 'express',
            method: req.method,
            endpoint: req.originalUrl || req.url || '/',
            statusCode,
            errorType: err.name || http.STATUS_CODES[statusCode] || 'Error',
            message: err.message || String(err),
            filePath: stackFrame ? stackFrame.filePath : null,
            line: stackFrame ? stackFrame.line : null,
            column: stackFrame ? stackFrame.column : null,
            rootCauseLocation: stackFrame
                ? {
                      filePath: stackFrame.filePath,
                      line: stackFrame.line,
                      column: stackFrame.column,
                      note: 'First application frame from thrown error stack'
                  }
                : null,
            expectedFailure: statusCode >= 400 && statusCode < 500,
            rawError: err.stack || err.message || String(err)
        });

        return next(err);
    };
}

/**
 * Capture the caller location right where `res.json()` / `res.send()` was invoked,
 * skipping TracePilot middleware frames and node_modules frames.
 */
function captureCallerFrame() {
    const stack = new Error().stack;
    return extractFirstAppFrame(stack);
}

function extractFirstAppFrame(stack) {
    if (!stack || typeof stack !== 'string') {
        return null;
    }
    const lines = stack.split('\n').slice(1);
    for (const line of lines) {
        if (
            line.includes('tracepilotExpress.js') ||
            line.includes('node_modules') ||
            line.includes('node:internal') ||
            line.includes('internal/')
        ) {
            continue;
        }
        const match = line.match(
            /\(?((?:file:\/\/\/|[a-zA-Z]:[\\/]|\/)[^():\n]+?\.(?:js|mjs|cjs|ts)):(\d+):(\d+)\)?/
        );
        if (match) {
            return {
                filePath: match[1],
                line: Number.parseInt(match[2], 10),
                column: Number.parseInt(match[3], 10)
            };
        }
    }
    return null;
}

function extractMessage(body, statusCode) {
    if (body && typeof body === 'object') {
        if (typeof body.error === 'string' && body.error.trim()) return body.error.trim();
        if (typeof body.message === 'string' && body.message.trim()) return body.message.trim();
        if (typeof body.detail === 'string' && body.detail.trim()) return body.detail.trim();
        if (body.error && typeof body.error === 'object' && typeof body.error.message === 'string') {
            return body.error.message.trim();
        }
    }
    if (typeof body === 'string' && body.trim()) {
        try {
            const parsed = JSON.parse(body);
            return extractMessage(parsed, statusCode);
        } catch (_error) {
            return body.trim().slice(0, 300);
        }
    }
    return http.STATUS_CODES[statusCode] || `HTTP ${statusCode}`;
}

function safeStringifyBody(body, method, endpoint, statusCode) {
    try {
        if (typeof body === 'object' && body !== null) {
            return JSON.stringify({ method, endpoint, statusCode, response: body }, null, 2).slice(0, 8000);
        }
        return JSON.stringify({ method, endpoint, statusCode, response: body || null }, null, 2).slice(0, 8000);
    } catch (_error) {
        return `${method} ${endpoint} -> HTTP ${statusCode}`;
    }
}

/**
 * Send event asynchronously to TracePilot's localhost collector.
 * Never throws and never delays or breaks the backend response.
 */
function sendEvent(collectorUrl, token, payload) {
    try {
        const target = new URL(collectorUrl);
        if (target.protocol !== 'http:') {
            return;
        }
        const data = JSON.stringify(payload);
        const headers = {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data)
        };
        if (token) {
            headers['x-tracepilot-token'] = token;
        }

        const req = http.request(
            {
                hostname: target.hostname,
                port: target.port ? Number(target.port) : 80,
                path: target.pathname + target.search,
                method: 'POST',
                headers,
                timeout: 1000
            },
            (res) => {
                // Drain response quietly to free the socket.
                res.resume();
            }
        );

        req.on('error', () => {
            // Silently ignore if TracePilot is closed or unreachable.
        });
        req.on('timeout', () => {
            req.destroy();
        });
        req.write(data);
        req.end();
    } catch (_error) {
        // Never disrupt user backend applications.
    }
}

module.exports = {
    tracepilotExpress,
    tracepilotExpressErrorHandler,
    DEFAULT_COLLECTOR_URL
};
