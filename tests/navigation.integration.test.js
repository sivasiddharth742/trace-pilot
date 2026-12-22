'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { NavigationService } = require('../src/services/navigationService');
const { DiagnosticDetector } = require('../src/detectors/diagnosticDetector');
const { ErrorStore } = require('../src/core/errorStore');
const { ErrorEngine } = require('../src/core/errorEngine');

function createMockVscode() {
    const calls = {
        opened: [],
        shown: [],
        revealed: [],
        warnings: [],
        selection: null,
        flashed: []
    };

    const mockEditor = {
        document: null,
        selection: null,
        revealRange(range, revealType) {
            calls.revealed.push({ range, revealType });
        },
        setDecorations() {}
    };

    const vscode = {
        DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
        TextEditorRevealType: { InCenter: 2 },
        Uri: {
            file: (fsPath) => ({ fsPath, scheme: 'file', toString: () => `file://${fsPath}` })
        },
        Position: class Position {
            constructor(line, character) {
                this.line = line;
                this.character = character;
            }
        },
        Range: class Range {
            constructor(start, end) {
                this.start = start;
                this.end = end;
            }
        },
        Selection: class Selection {
            constructor(anchor, active) {
                this.anchor = anchor;
                this.active = active;
            }
        },
        workspace: {
            workspaceFolders: [{ uri: { fsPath: '/workspace' } }],
            textDocuments: [],
            async openTextDocument(uri) {
                calls.opened.push(uri.fsPath);
                const doc = {
                    uri,
                    languageId: 'javascript',
                    lineCount: 50,
                    lineAt: () => ({ text: '    console.log(user.name);' })
                };
                mockEditor.document = doc;
                return doc;
            },
            onDidChangeTextDocument: () => ({ dispose() {} })
        },
        window: {
            async showTextDocument(document, options) {
                calls.shown.push({ path: document.uri.fsPath, options });
                return mockEditor;
            },
            async showWarningMessage(msg) {
                calls.warnings.push(msg);
                return 'Cancel';
            },
            showErrorMessage(msg) {
                calls.warnings.push(msg);
            },
            onDidChangeActiveTextEditor: () => ({ dispose() {} })
        },
        languages: {
            _entries: [],
            getDiagnostics(uri) {
                if (uri) {
                    const found = this._entries.find(([entryUri]) => entryUri.toString() === uri.toString());
                    return found ? found[1] : [];
                }
                return this._entries;
            },
            onDidChangeDiagnostics: () => ({ dispose() {} })
        }
    };

    return { vscode, calls, mockEditor };
}

test('19. Exact source code navigation opens file, selects position, reveals range, and flashes highlight', async () => {
    const { vscode, calls, mockEditor } = createMockVscode();
    const navigation = new NavigationService({
        vscode,
        highlightService: {
            flashRange: (_editor, range) => calls.flashed.push(range)
        },
        getWorkspaceRoots: () => ['/workspace'],
        allowExternalNavigation: () => false,
        fileExists: (filePath) => filePath === '/workspace/src/server.js'
    });

    const result = await navigation.navigateToError({
        filePath: 'src/server.js',
        line: 24,
        column: 10,
        severity: 'error'
    });

    assert.equal(result.success, true);
    assert.deepEqual(calls.opened, ['/workspace/src/server.js']);
    assert.equal(calls.shown.length, 1);
    assert.equal(mockEditor.selection.anchor.line, 23);
    assert.equal(mockEditor.selection.anchor.character, 9);
    assert.equal(calls.revealed.length, 1);
    assert.equal(calls.flashed.length, 1);
});

test('Navigation refuses to silently open untrusted files outside workspace', async () => {
    const { vscode, calls } = createMockVscode();
    const navigation = new NavigationService({
        vscode,
        getWorkspaceRoots: () => ['/workspace'],
        allowExternalNavigation: () => false,
        fileExists: () => true
    });

    const result = await navigation.navigateToError({
        filePath: '/etc/shadow',
        line: 1,
        column: 1
    });

    assert.equal(result.success, false);
    assert.equal(result.reason, 'external-denied');
    assert.equal(calls.opened.length, 0);
    assert.equal(calls.warnings.length, 1);
});

test('Navigation safely reports errors without source locations', async () => {
    const { vscode, calls } = createMockVscode();
    const navigation = new NavigationService({
        vscode,
        getWorkspaceRoots: () => ['/workspace'],
        fileExists: () => true
    });

    const result = await navigation.navigateToError({ filePath: null, line: null, column: null });
    assert.equal(result.success, false);
    assert.equal(result.reason, 'no-location');
    assert.equal(calls.opened.length, 0);
});

test('DiagnosticDetector scans IDE diagnostics and removes resolved files', () => {
    const { vscode } = createMockVscode();
    const store = new ErrorStore();
    const engine = new ErrorEngine({
        store,
        getWorkspaceRoots: () => ['/workspace'],
        fileExists: () => true
    });

    const fileUri = vscode.Uri.file('/workspace/app.js');
    vscode.languages._entries = [
        [
            fileUri,
            [
                {
                    severity: vscode.DiagnosticSeverity.Error,
                    source: 'ts',
                    code: 1002,
                    message: 'Unterminated string literal.',
                    range: { start: { line: 0, character: 12 }, end: { line: 0, character: 24 } }
                }
            ]
        ]
    ];

    const detector = new DiagnosticDetector({
        vscode,
        errorEngine: engine,
        store
    });

    detector.scanAll();
    assert.equal(store.getSnapshot().totalErrors, 1);
    assert.equal(store.getSnapshot().diagnostics[0].language, 'javascript');
    assert.equal(store.getSnapshot().diagnostics[0].line, 1);
    assert.equal(store.getSnapshot().diagnostics[0].column, 13);

    // Fix the error and rescan: entry must vanish cleanly.
    vscode.languages._entries = [];
    detector.scanAll();
    assert.equal(store.getSnapshot().totalErrors, 0);
    detector.dispose();
});
