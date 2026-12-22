'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/errors.json');
const { ErrorStore } = require('../src/core/errorStore');
const { ErrorEngine } = require('../src/core/errorEngine');
const { resolveSourcePath, isInWorkspace, fileUrlToPath } = require('../src/utils/pathUtils');
const { redactSecrets } = require('../src/utils/terminalUtils');
const { buildErrorContextText } = require('../src/services/aiIntegrationService');

test('14. Duplicate error detection increments repeatCount instead of duplicating', () => {
    const store = new ErrorStore({ maxRuntimeErrors: 50 });
    const engine = new ErrorEngine({
        store,
        getWorkspaceRoots: () => ['/home/dev/project'],
        fileExists: () => true
    });

    const first = engine.processRuntimeOutput(fixtures.jsUndefinedProperty);
    const second = engine.processRuntimeOutput(fixtures.jsUndefinedProperty);

    assert.equal(first[0].isDuplicate, false);
    assert.equal(second[0].isDuplicate, true);
    assert.equal(store.getRuntimeErrors().length, 1);
    assert.equal(store.getRuntimeErrors()[0].repeatCount, 2);
});

test('15. Windows file path parsing & workspace boundary check', () => {
    const roots = ['C:\\workspace'];
    const result = resolveSourcePath('C:\\workspace\\src\\server.js', roots, () => true);
    assert.equal(result.inWorkspace, true);
    assert.equal(result.resolvedPath, 'C:\\workspace\\src\\server.js');

    assert.equal(isInWorkspace('C:\\Windows\\System32\\cmd.exe', roots), false);
    assert.equal(fileUrlToPath('file:///C:/workspace/src/server.js'), 'C:/workspace/src/server.js');
});

test('16. Linux file path parsing & workspace boundary check', () => {
    const roots = ['/home/dev/project'];
    const result = resolveSourcePath('/home/dev/project/src/app.js', roots, () => true);
    assert.equal(result.inWorkspace, true);
    assert.equal(isInWorkspace('/etc/passwd', roots), false);
    assert.equal(fileUrlToPath('file:///home/dev/project/src/app.js'), '/home/dev/project/src/app.js');
});

test('Prefers workspace frame over node_modules dependency frame and preserves rootCauseLocation', () => {
    const store = new ErrorStore();
    const engine = new ErrorEngine({
        store,
        getWorkspaceRoots: () => ['/home/dev/project'],
        fileExists: () => true
    });

    const raw = [
        "TypeError: Cannot read properties of undefined (reading 'email')",
        '    at validate (/home/dev/project/node_modules/some-lib/index.js:12:9)',
        '    at handleSignup (/home/dev/project/src/controllers/auth.js:27:5)'
    ].join('\n');

    const [entry] = engine.processRuntimeOutput(raw);
    assert.equal(entry.error.filePath, '/home/dev/project/src/controllers/auth.js');
    assert.equal(entry.error.line, 27);
    assert.ok(entry.error.rootCauseLocation);
    assert.equal(
        entry.error.rootCauseLocation.filePath,
        '/home/dev/project/node_modules/some-lib/index.js'
    );
});

test('18. Resolved diagnostics disappear automatically from store and panel snapshot', () => {
    const store = new ErrorStore();
    const engine = new ErrorEngine({
        store,
        getWorkspaceRoots: () => ['/home/dev/project'],
        fileExists: () => true
    });

    engine.processDiagnosticsForFile('file:///home/dev/project/app.js', [
        {
            language: 'javascript',
            category: 'syntax',
            severity: 'error',
            errorType: 'SyntaxError',
            message: 'Unterminated string literal',
            filePath: '/home/dev/project/app.js',
            line: 1,
            column: 13
        }
    ]);

    assert.equal(store.getSnapshot().totalErrors, 1);
    assert.equal(store.getSnapshot().realTimeCount, 1);

    // Simulate developer fixing the quote.
    engine.processDiagnosticsForFile('file:///home/dev/project/app.js', []);

    assert.equal(store.getSnapshot().totalErrors, 0);
    assert.equal(store.getSnapshot().realTimeCount, 0);
});

test('Bounded runtime error history respects maxRuntimeErrors', () => {
    const store = new ErrorStore({ maxRuntimeErrors: 10 });
    for (let i = 0; i < 20; i += 1) {
        store.addRuntimeError({
            id: `err-${i}`,
            language: 'javascript',
            category: 'runtime',
            severity: 'error',
            errorType: 'Error',
            message: `Error number ${i}`,
            filePath: null,
            line: null,
            column: null,
            source: 'terminal',
            rawError: `Error ${i}`,
            timestamp: new Date().toISOString(),
            repeatCount: 1
        });
    }
    assert.equal(store.getRuntimeErrors().length, 10);
    assert.equal(store.getRuntimeErrors()[0].id, 'err-19');
});

test('AI context builder redacts sensitive secrets and tokens', () => {
    const secretText = 'Connection failed: postgres://admin:supersecret@db.local:5432/app api_key=sk-1234567890abcdef123456';
    const redacted = redactSecrets(secretText);
    assert.equal(redacted.includes('supersecret'), false);
    assert.equal(redacted.includes('sk-1234567890abcdef123456'), false);
    assert.match(redacted, /\[REDACTED\]/);

    const context = buildErrorContextText(
        {
            language: 'javascript',
            category: 'database',
            errorType: 'ConnectionError',
            message: secretText,
            explanation: 'Could not connect to database.',
            suggestion: 'Check connection settings.',
            filePath: null,
            line: null,
            column: null,
            inWorkspace: false,
            rawError: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef'
        },
        { includeSnippet: false }
    );
    assert.equal(context.includes('supersecret'), false);
    assert.equal(context.includes('eyJhbGciOiJIUzI1NiJ9'), false);
});
