'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DiagnosticDetector, isExcludedPath } = require('../src/detectors/diagnosticDetector');
const { ErrorStore } = require('../src/core/errorStore');
const { ErrorEngine } = require('../src/core/errorEngine');

function createEventEmitter() {
    const listeners = [];
    const register = (fn) => {
        listeners.push(fn);
        return {
            dispose: () => {
                const idx = listeners.indexOf(fn);
                if (idx !== -1) listeners.splice(idx, 1);
            }
        };
    };
    register.fire = (event) => {
        for (const fn of listeners.slice()) {
            fn(event);
        }
    };
    return register;
}

function createWorkspaceMock() {
    const diagnosticsMap = new Map();
    const openedFiles = [];
    let discoveredFiles = [];

    const onDidChangeDiagnostics = createEventEmitter();
    const onDidOpenTextDocument = createEventEmitter();
    const onDidChangeTextDocument = createEventEmitter();
    const onDidSaveTextDocument = createEventEmitter();
    const onDidCreateFiles = createEventEmitter();
    const onDidRenameFiles = createEventEmitter();
    const onDidDeleteFiles = createEventEmitter();
    const onDidChangeWorkspaceFolders = createEventEmitter();
    const onDidChangeActiveTextEditor = createEventEmitter();

    const makeUri = (fsPath) => ({
        fsPath,
        scheme: 'file',
        toString: () => `file://${fsPath}`
    });

    const vscode = {
        DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
        Uri: { file: makeUri },
        languages: {
            getDiagnostics(uri) {
                if (uri) {
                    return diagnosticsMap.get(uri.toString()) || [];
                }
                return Array.from(diagnosticsMap.entries()).map(([key, list]) => [
                    makeUri(key.replace(/^file:\/\//, '')),
                    list
                ]);
            },
            onDidChangeDiagnostics
        },
        workspace: {
            workspaceFolders: [{ name: 'fishley-backend', uri: makeUri('/workspace/fishley') }],
            textDocuments: [],
            async findFiles() {
                return discoveredFiles.slice();
            },
            fs: {
                async stat() {
                    return { size: 512 };
                }
            },
            async openTextDocument(uri) {
                openedFiles.push(uri.fsPath);
                const doc = { uri, languageId: uri.fsPath.endsWith('.py') ? 'python' : 'javascript' };
                onDidOpenTextDocument.fire(doc);
                return doc;
            },
            onDidOpenTextDocument,
            onDidChangeTextDocument,
            onDidSaveTextDocument,
            onDidCreateFiles,
            onDidRenameFiles,
            onDidDeleteFiles,
            onDidChangeWorkspaceFolders
        },
        window: {
            onDidChangeActiveTextEditor
        }
    };

    const setDiagnostics = (fsPath, list) => {
        const uri = makeUri(fsPath);
        if (!list || list.length === 0) {
            diagnosticsMap.delete(uri.toString());
        } else {
            diagnosticsMap.set(uri.toString(), list);
        }
        onDidChangeDiagnostics.fire({ uris: [uri] });
    };

    return {
        vscode,
        makeUri,
        setDiagnostics,
        setDiscoveredFiles: (uris) => {
            discoveredFiles = uris;
        },
        openedFiles,
        events: {
            onDidOpenTextDocument,
            onDidChangeTextDocument,
            onDidSaveTextDocument,
            onDidCreateFiles,
            onDidRenameFiles,
            onDidDeleteFiles,
            onDidChangeWorkspaceFolders
        }
    };
}

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

test('Excluded paths skip node_modules, .git, dist, build, and virtual environments', () => {
    assert.equal(isExcludedPath('/workspace/node_modules/express/index.js'), true);
    assert.equal(isExcludedPath('/workspace/.git/config'), true);
    assert.equal(isExcludedPath('/workspace/dist/bundle.js'), true);
    assert.equal(isExcludedPath('/workspace/.venv/lib/python3.14/site.py'), true);
    assert.equal(isExcludedPath('/workspace/src/server.js'), false);
});

test('WS 1-7: Initial scan, warmup, create, edit, save, fix, rename, and delete lifecycle', async () => {
    const mock = createWorkspaceMock();
    const store = new ErrorStore();
    const engine = new ErrorEngine({
        store,
        getWorkspaceRoots: () => ['/workspace/fishley'],
        fileExists: () => true
    });

    const existingFile = mock.makeUri('/workspace/fishley/src/existing.js');
    const ignoredFile = mock.makeUri('/workspace/fishley/node_modules/pkg/bad.js');
    mock.setDiscoveredFiles([existingFile, ignoredFile]);

    // Pre-existing syntax error before activation.
    mock.setDiagnostics('/workspace/fishley/src/existing.js', [
        {
            severity: 0,
            source: 'ts',
            code: 1002,
            message: 'Unterminated string literal.',
            range: { start: { line: 0, character: 12 }, end: { line: 0, character: 24 } }
        }
    ]);

    const detector = new DiagnosticDetector({
        vscode: mock.vscode,
        errorEngine: engine,
        store,
        getDebounceMs: () => 50,
        getMaxWarmupFiles: () => 10
    });

    detector.start();
    await wait(90);

    // Existing error detected automatically; node_modules file was skipped.
    assert.equal(store.getSnapshot().codeErrorCount, 1);
    assert.ok(mock.openedFiles.includes('/workspace/fishley/src/existing.js'));
    assert.equal(mock.openedFiles.includes('/workspace/fishley/node_modules/pkg/bad.js'), false);

    // Create a brand-new hello.js with a missing quote.
    const helloUri = mock.makeUri('/workspace/fishley/hello.js');
    mock.setDiagnostics('/workspace/fishley/hello.js', [
        {
            severity: 0,
            source: 'ts',
            code: 1002,
            message: 'Unterminated string literal.',
            range: { start: { line: 0, character: 12 }, end: { line: 0, character: 24 } }
        }
    ]);
    mock.events.onDidCreateFiles.fire({ files: [helloUri] });
    await wait(90);
    assert.equal(store.getSnapshot().codeErrorCount, 2);

    // Edit & save hello.js to fix the error -> must disappear automatically.
    mock.setDiagnostics('/workspace/fishley/hello.js', []);
    mock.events.onDidChangeTextDocument.fire({ document: { uri: helloUri } });
    mock.events.onDidSaveTextDocument.fire({ uri: helloUri });
    await wait(90);
    assert.equal(store.getSnapshot().codeErrorCount, 1);

    // Rename existing.js -> renamed.js cleans up old URI diagnostics.
    const renamedUri = mock.makeUri('/workspace/fishley/src/renamed.js');
    mock.setDiagnostics('/workspace/fishley/src/renamed.js', [
        {
            severity: 1,
            source: 'eslint',
            message: 'Unused variable x',
            range: { start: { line: 2, character: 4 }, end: { line: 2, character: 5 } }
        }
    ]);
    mock.events.onDidRenameFiles.fire({ files: [{ oldUri: existingFile, newUri: renamedUri }] });
    await wait(90);
    assert.equal(store.getSnapshot().codeErrorCount, 0);
    assert.equal(store.getSnapshot().totalWarnings, 1);

    // Delete renamed.js -> removes stale warning immediately.
    mock.events.onDidDeleteFiles.fire({ files: [renamedUri] });
    assert.equal(store.getSnapshot().totalWarnings, 0);

    detector.dispose();
});

test('WS 8 & 10: Multi-root workspace folder change rescans multiple language providers', async () => {
    const mock = createWorkspaceMock();
    mock.vscode.workspace.workspaceFolders = [
        { name: 'backend', uri: mock.makeUri('/workspace/backend') },
        { name: 'service-py', uri: mock.makeUri('/workspace/service-py') }
    ];

    const store = new ErrorStore();
    const engine = new ErrorEngine({
        store,
        getWorkspaceRoots: () => ['/workspace/backend', '/workspace/service-py'],
        fileExists: () => true
    });

    const detector = new DiagnosticDetector({
        vscode: mock.vscode,
        errorEngine: engine,
        store,
        getDebounceMs: () => 50,
        isWarmupEnabled: () => false
    });

    detector.start();

    mock.setDiagnostics('/workspace/backend/src/server.js', [
        {
            severity: 0,
            source: 'ts',
            message: 'Unexpected token',
            range: { start: { line: 10, character: 2 }, end: { line: 10, character: 3 } }
        }
    ]);
    mock.setDiagnostics('/workspace/service-py/app.py', [
        {
            severity: 0,
            source: 'Pylance',
            message: "SyntaxError: unterminated string literal",
            range: { start: { line: 0, character: 6 }, end: { line: 0, character: 18 } }
        }
    ]);

    mock.events.onDidChangeWorkspaceFolders.fire({ added: [], removed: [] });
    await wait(80);

    const snap = store.getSnapshot();
    assert.equal(snap.codeErrorCount, 2);
    const langs = snap.diagnostics.map((d) => d.language).sort();
    assert.deepEqual(langs, ['javascript', 'python']);

    detector.dispose();
});
