'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { execFile } = require('child_process');
const path = require('path');
const { ErrorStore } = require('../src/core/errorStore');
const { ErrorEngine } = require('../src/core/errorEngine');
const { ApiMonitorServer } = require('../src/detectors/apiMonitorServer');
const { HttpProxyServer } = require('../src/detectors/httpProxyServer');
const {
    tracepilotExpress,
    tracepilotExpressErrorHandler
} = require('../integrations/express/tracepilotExpress');

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpRequest(options, body) {
    return new Promise((resolve, reject) => {
        const req = http.request(options, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                resolve({
                    statusCode: res.statusCode,
                    headers: res.headers,
                    body: Buffer.concat(chunks).toString('utf8')
                });
            });
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

/**
 * Create a tiny Express-compatible server using built-in http so we can test
 * tracepilotExpress middleware live with zero external dependencies.
 */
function startFakeExpressServer(collectorUrl, token = '') {
    const mw = tracepilotExpress({ collectorUrl, token });
    const errMw = tracepilotExpressErrorHandler({ collectorUrl, token });

    const server = http.createServer((req, res) => {
        // Attach Express-like helpers used by tracepilotExpress.
        res.status = (code) => {
            res.statusCode = code;
            return res;
        };
        res.json = (obj) => {
            const data = JSON.stringify(obj);
            if (!res.headersSent) {
                res.setHeader('Content-Type', 'application/json');
                res.setHeader('Content-Length', Buffer.byteLength(data));
            }
            res.end(data);
            return res;
        };
        res.send = (data) => {
            const buf = Buffer.isBuffer(data) ? data : String(data);
            if (!res.headersSent) {
                res.setHeader('Content-Length', Buffer.byteLength(buf));
            }
            res.end(buf);
            return res;
        };
        res.locals = {};
        req.originalUrl = req.url;

        mw(req, res, () => {
            const route = (req.url || '/').split('?')[0];
            if (route === '/api/roles') {
                // Exact Fishley backend 401 scenario — NO exception thrown, NO terminal log.
                res.status(401).json({
                    success: false,
                    error: 'Unauthorized: Firebase ID token has expired.'
                });
                return;
            }
            if (route === '/api/crash') {
                const err = new Error('Unexpected database timeout');
                err.statusCode = 500;
                errMw(err, req, res, () => {
                    res.status(500).json({ success: false, error: err.message });
                });
                return;
            }
            res.status(200).json({ success: true, data: [] });
        });
    });

    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, port: server.address().port });
        });
    });
}

test('API 11-13, 17-18, 20-21, 25: Live Express middleware captures Fishley 401, 500, concurrency, duplicates, and cleans up', async () => {
    const store = new ErrorStore();
    const engine = new ErrorEngine({
        store,
        getWorkspaceRoots: () => [path.resolve(__dirname, '..')],
        fileExists: () => true
    });

    const monitor = new ApiMonitorServer({
        errorEngine: engine,
        isEnabled: () => true,
        getPort: () => 0,
        getToken: () => 'local-test-secret'
    });

    const status = await monitor.start();
    assert.equal(status.running, true);
    const collectorUrl = `http://127.0.0.1:${status.port}/__tracepilot/event`;

    const backend = await startFakeExpressServer(collectorUrl, 'local-test-secret');

    try {
        // 1. Health check endpoint works.
        const health = await httpRequest({
            hostname: '127.0.0.1',
            port: status.port,
            path: '/__tracepilot/health',
            method: 'GET'
        });
        assert.equal(health.statusCode, 200);

        // 2. Fishley 401 Firebase token expired (no exception thrown, no terminal output).
        const res401 = await httpRequest({
            hostname: '127.0.0.1',
            port: backend.port,
            path: '/api/roles?token=secret-jwt-value',
            method: 'GET',
            headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret' }
        });
        assert.equal(res401.statusCode, 401);
        assert.match(res401.body, /Firebase ID token has expired/);

        // 3. Express 500 error with thrown stack frame metadata.
        const res500 = await httpRequest({
            hostname: '127.0.0.1',
            port: backend.port,
            path: '/api/crash',
            method: 'GET'
        });
        assert.equal(res500.statusCode, 500);

        // 4. Duplicate + concurrent requests.
        await Promise.all(
            Array.from({ length: 5 }, () =>
                httpRequest({
                    hostname: '127.0.0.1',
                    port: backend.port,
                    path: '/api/roles?token=secret-jwt-value',
                    method: 'GET'
                })
            )
        );

        await wait(250);

        const snap = store.getSnapshot();
        assert.equal(snap.apiErrorCount, 2);

        const rolesErr = snap.api.find((item) => item.statusCode === 401);
        assert.ok(rolesErr);
        assert.equal(rolesErr.framework, 'express');
        assert.equal(rolesErr.expectedFailure, true);
        assert.equal(rolesErr.repeatCount, 6);
        assert.match(rolesErr.explanation, /expired Firebase/i);
        assert.match(rolesErr.suggestion, /refresh/i);
        // Secret query param and bearer token must NEVER appear.
        assert.equal(rolesErr.endpoint.includes('secret-jwt-value'), false);
        assert.match(rolesErr.endpoint, /\[REDACTED\]/);
        assert.equal(rolesErr.rawError.includes('eyJhbGciOiJIUzI1NiJ9'), false);

        const crashErr = snap.api.find((item) => item.statusCode === 500);
        assert.ok(crashErr);
        assert.equal(crashErr.expectedFailure, false);
        assert.ok(crashErr.filePath, 'Thrown error should capture real source file path');
        assert.ok(crashErr.line > 0, 'Thrown error should capture real line number');

        // 5. Reject missing/invalid token.
        const unauthEvent = await httpRequest(
            {
                hostname: '127.0.0.1',
                port: status.port,
                path: '/__tracepilot/event',
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            },
            JSON.stringify({ statusCode: 500, message: 'spoofed' })
        );
        assert.equal(unauthEvent.statusCode, 401);
    } finally {
        await new Promise((resolve) => backend.server.close(resolve));
        await monitor.stop();
    }

    assert.equal(monitor.getStatus().running, false);
});

test('API 14: Live Python WSGI middleware captures 422 validation error', async () => {
    const store = new ErrorStore();
    const engine = new ErrorEngine({ store });
    const monitor = new ApiMonitorServer({
        errorEngine: engine,
        isEnabled: () => true,
        getPort: () => 0
    });
    const status = await monitor.start();
    const collectorUrl = `http://127.0.0.1:${status.port}/__tracepilot/event`;
    const pyDir = path.resolve(__dirname, '..', 'integrations', 'python');

    try {
        const script = [
            'import sys, time',
            `sys.path.insert(0, ${JSON.stringify(pyDir)})`,
            'from tracepilot_middleware import TracePilotWSGIMiddleware',
            'def app(environ, start_response):',
            '    start_response("422 Unprocessable Entity", [("Content-Type", "application/json")])',
            '    return [b\'{"detail": "Field email is required"}\']',
            `wrapped = TracePilotWSGIMiddleware(app, collector_url=${JSON.stringify(collectorUrl)}, framework="flask")`,
            'captured = {}',
            'def sr(s, h, e=None): captured["status"] = s',
            'body = b"".join(wrapped({"REQUEST_METHOD": "POST", "PATH_INFO": "/users"}, sr))',
            'assert captured["status"].startswith("422")',
            'assert b"email is required" in body',
            'time.sleep(0.3)'
        ].join('\n');

        await new Promise((resolve, reject) => {
            execFile('python', ['-c', script], { timeout: 5000 }, (err, _stdout, stderr) => {
                if (err) {
                    reject(new Error(`Python integration test failed: ${stderr || err.message}`));
                    return;
                }
                resolve();
            });
        });

        await wait(100);
        const snap = store.getSnapshot();
        assert.equal(snap.apiErrorCount, 1);
        assert.equal(snap.api[0].language, 'python');
        assert.equal(snap.api[0].framework, 'flask');
        assert.equal(snap.api[0].statusCode, 422);
        assert.match(snap.api[0].message, /email is required/i);
    } finally {
        await monitor.stop();
    }
});

test('API 15, 16, 19, 22, 23: PHP 401 & Java 500 event contracts, secret redaction, disabled monitor', async () => {
    const store = new ErrorStore();
    const engine = new ErrorEngine({ store });
    let enabled = true;

    const monitor = new ApiMonitorServer({
        errorEngine: engine,
        isEnabled: () => enabled,
        getPort: () => 0
    });
    const status = await monitor.start();

    try {
        // PHP 401 event contract (no source metadata -> null filePath/line, never invented).
        const phpRes = await httpRequest(
            {
                hostname: '127.0.0.1',
                port: status.port,
                path: '/__tracepilot/event',
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            },
            JSON.stringify({
                language: 'php',
                framework: 'laravel',
                method: 'GET',
                endpoint: '/api/profile',
                statusCode: 401,
                message: 'Unauthenticated. api_key=super-secret-value'
            })
        );
        assert.equal(phpRes.statusCode, 202);

        // Java Spring Boot 500 event contract.
        const javaRes = await httpRequest(
            {
                hostname: '127.0.0.1',
                port: status.port,
                path: '/__tracepilot/event',
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            },
            JSON.stringify({
                language: 'java',
                framework: 'spring-boot',
                method: 'POST',
                endpoint: '/orders',
                statusCode: 500,
                message: 'NullPointerException in OrderService'
            })
        );
        assert.equal(javaRes.statusCode, 202);

        const snap = store.getSnapshot();
        assert.equal(snap.apiErrorCount, 2);

        const phpErr = snap.api.find((item) => item.language === 'php');
        assert.equal(phpErr.filePath, null);
        assert.equal(phpErr.line, null);
        assert.equal(phpErr.message.includes('super-secret-value'), false);

        const javaErr = snap.api.find((item) => item.language === 'java');
        assert.equal(javaErr.statusCode, 500);
        assert.equal(javaErr.expectedFailure, false);

        // Monitoring disabled returns 503 and does not record.
        enabled = false;
        const disabledRes = await httpRequest(
            {
                hostname: '127.0.0.1',
                port: status.port,
                path: '/__tracepilot/event',
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            },
            JSON.stringify({ statusCode: 500, message: 'should not be recorded' })
        );
        assert.equal(disabledRes.statusCode, 503);
        assert.equal(store.getSnapshot().apiErrorCount, 2);
    } finally {
        await monitor.stop();
    }
});

test('API 12, 19, 24, 25: Optional localhost HTTP proxy forwards responses untouched and rejects missing target', async () => {
    const store = new ErrorStore();
    const engine = new ErrorEngine({ store });

    // Unconfigured proxy fails cleanly without crashing.
    const unconfigured = new HttpProxyServer({ errorEngine: engine });
    const badStatus = await unconfigured.start('');
    assert.equal(badStatus.running, false);
    assert.match(badStatus.error, /not configured/i);

    // Real backend returning Fishley 401 JSON.
    const backend = http.createServer((_req, res) => {
        const body = JSON.stringify({
            success: false,
            error: 'Unauthorized: Firebase ID token has expired.'
        });
        res.writeHead(401, {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body)
        });
        res.end(body);
    });
    await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
    const backendPort = backend.address().port;

    const proxy = new HttpProxyServer({
        errorEngine: engine,
        getPort: () => 0
    });
    const proxyStatus = await proxy.start(`http://127.0.0.1:${backendPort}`);
    assert.equal(proxyStatus.running, true);

    try {
        const clientRes = await httpRequest({
            hostname: '127.0.0.1',
            port: proxyStatus.port,
            path: '/api/roles',
            method: 'GET',
            headers: { Authorization: 'Bearer should-not-be-logged' }
        });
        // Response relayed straight back untouched.
        assert.equal(clientRes.statusCode, 401);
        assert.deepEqual(JSON.parse(clientRes.body), {
            success: false,
            error: 'Unauthorized: Firebase ID token has expired.'
        });

        await wait(50);
        const snap = store.getSnapshot();
        assert.equal(snap.apiErrorCount, 1);
        const err = snap.api[0];
        assert.equal(err.source, 'http-proxy');
        assert.equal(err.statusCode, 401);
        assert.equal(err.filePath, null);
        assert.equal(err.line, null);
        assert.equal(err.rawError.includes('should-not-be-logged'), false);
    } finally {
        await proxy.stop();
        await new Promise((resolve) => backend.close(resolve));
    }

    assert.equal(proxy.getStatus().running, false);
});
