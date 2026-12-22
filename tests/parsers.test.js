'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./fixtures/errors.json');
const { parseTerminalOutput } = require('../src/parsers');
const { stripAnsi } = require('../src/utils/terminalUtils');
const { explainError } = require('../src/services/explanationService');

test('1. Missing quotation mark in Hello World (JS)', () => {
    const parsed = parseTerminalOutput(fixtures.jsMissingQuote, { languageHint: 'javascript' });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].language, 'javascript');
    assert.equal(parsed[0].category, 'syntax');
    assert.equal(parsed[0].line, 1);
    assert.ok(parsed[0].filePath.endsWith('app.js'));
    assert.equal(parsed[0].column, 13);

    const explained = explainError(parsed[0]);
    assert.match(explained.explanation, /string|quotation|quote/i);
});

test('2. Missing closing bracket explanation rule', () => {
    const explained = explainError({
        language: 'javascript',
        category: 'syntax',
        errorType: 'SyntaxError',
        message: "expected ']'"
    });
    assert.equal(explained.category, 'syntax');
    assert.match(explained.explanation, /bracket/i);
    assert.match(explained.suggestion, /\[|\]/);
});

test('3. Invalid JavaScript syntax detection & explanation', () => {
    const raw = `app.js:6\nconst list = [1, 2, 3;\n                     ^\n\nSyntaxError: Unexpected token ';'`;
    const parsed = parseTerminalOutput(raw);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].errorType, 'SyntaxError');
    assert.equal(parsed[0].line, 6);
    assert.equal(parsed[0].column, 22);
});

test('4. Python syntax error (missing quote)', () => {
    const parsed = parseTerminalOutput(fixtures.pythonSyntaxError);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].language, 'python');
    assert.equal(parsed[0].category, 'syntax');
    assert.equal(parsed[0].line, 1);
    assert.equal(parsed[0].column, 11);
    assert.equal(parsed[0].filePath, '/home/dev/project/main.py');

    const explained = explainError(parsed[0]);
    assert.match(explained.explanation, /quotation mark/i);
});

test('5. Java compilation error & runtime NullPointerException', () => {
    const compileParsed = parseTerminalOutput(fixtures.javaCompileError);
    assert.equal(compileParsed.length, 1);
    assert.equal(compileParsed[0].language, 'java');
    assert.equal(compileParsed[0].category, 'compile');
    assert.equal(compileParsed[0].line, 8);
    assert.equal(compileParsed[0].filePath, 'Main.java');

    const runtimeParsed = parseTerminalOutput(fixtures.javaRuntimeError);
    assert.equal(runtimeParsed.length, 1);
    assert.equal(runtimeParsed[0].language, 'java');
    assert.equal(runtimeParsed[0].errorType, 'NullPointerException');
    assert.equal(runtimeParsed[0].line, 15);
    assert.equal(runtimeParsed[0].filePath, 'Main.java');
});

test('6. C and C++ compiler errors (GCC & Clang)', () => {
    const cParsed = parseTerminalOutput(fixtures.cGccError);
    assert.equal(cParsed.length, 1);
    assert.equal(cParsed[0].language, 'c');
    assert.equal(cParsed[0].line, 10);
    assert.equal(cParsed[0].column, 5);

    const cppParsed = parseTerminalOutput(fixtures.cppClangError);
    assert.equal(cppParsed.length, 1);
    assert.equal(cppParsed[0].language, 'cpp');
    assert.equal(cppParsed[0].line, 42);
    assert.equal(cppParsed[0].column, 12);
});

test('7. Node.js runtime ReferenceError with Windows path', () => {
    const parsed = parseTerminalOutput(fixtures.jsReferenceError);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].errorType, 'ReferenceError');
    assert.equal(parsed[0].filePath, 'C:\\workspace\\src\\server.js');
    assert.equal(parsed[0].line, 24);
    assert.equal(parsed[0].column, 10);
    assert.equal(parsed[0].locations.length, 2);
});

test('8. Undefined property access (TypeError)', () => {
    const parsed = parseTerminalOutput(fixtures.jsUndefinedProperty);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].errorType, 'TypeError');
    assert.equal(parsed[0].filePath, '/home/dev/project/src/controllers/userController.js');
    assert.equal(parsed[0].line, 42);
    assert.equal(parsed[0].column, 15);

    const explained = explainError(parsed[0]);
    assert.match(explained.explanation, /name/);
    assert.match(explained.explanation, /undefined/);
});

test('9. Database connection failure (ECONNREFUSED)', () => {
    const parsed = parseTerminalOutput(fixtures.jsDbConnectionError);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].category, 'database');
    assert.equal(parsed[0].code, 'ECONNREFUSED');
    assert.equal(parsed[0].line, 12);

    const explained = explainError(parsed[0]);
    assert.match(explained.explanation, /connect|database/i);
});

test('10. Port already in use (EADDRINUSE)', () => {
    const parsed = parseTerminalOutput(fixtures.jsPortInUse);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].category, 'network');
    assert.equal(parsed[0].code, 'EADDRINUSE');

    const explained = explainError(parsed[0]);
    assert.match(explained.explanation, /3000/);
    assert.match(explained.explanation, /already in use/i);
});

test('11. Module not found', () => {
    const parsed = parseTerminalOutput(fixtures.jsModuleNotFound);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].category, 'config');
    assert.equal(parsed[0].code, 'MODULE_NOT_FOUND');

    const explained = explainError(parsed[0]);
    assert.match(explained.explanation, /dotenv/);
});

test('12. Multiline Python stack trace reverses frames to crash site first', () => {
    const parsed = parseTerminalOutput(fixtures.pythonTraceback);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].language, 'python');
    assert.equal(parsed[0].errorType, 'KeyError');
    assert.equal(parsed[0].filePath, '/home/dev/project/db.py');
    assert.equal(parsed[0].line, 12);
    assert.equal(parsed[0].locations.length, 2);
});

test('13. Multiple errors in a single terminal output chunk', () => {
    const parsed = parseTerminalOutput(fixtures.jsMultipleErrors);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].errorType, 'ReferenceError');
    assert.equal(parsed[1].errorType, 'TypeError');
});

test('Additional languages: TypeScript, C#, Go, Rust, PHP, and ANSI stripping', () => {
    const ts = parseTerminalOutput(fixtures.tsError);
    assert.equal(ts[0].language, 'typescript');
    assert.equal(ts[0].code, 'TS2322');
    assert.equal(ts[0].line, 10);

    const cs = parseTerminalOutput(fixtures.csharpCompileError);
    assert.equal(cs[0].language, 'csharp');
    assert.equal(cs[0].code, 'CS1002');
    assert.equal(cs[0].line, 12);

    const goComp = parseTerminalOutput(fixtures.goCompileError);
    assert.equal(goComp[0].language, 'go');
    assert.equal(goComp[0].line, 12);

    const goPanic = parseTerminalOutput(fixtures.goPanic);
    assert.equal(goPanic[0].language, 'go');
    assert.equal(goPanic[0].errorType, 'GoPanic');
    assert.equal(goPanic[0].line, 15);

    const rs = parseTerminalOutput(fixtures.rustCompileError);
    assert.equal(rs[0].language, 'rust');
    assert.equal(rs[0].code, 'E0425');
    assert.equal(rs[0].line, 10);

    const php = parseTerminalOutput(fixtures.phpParseError);
    assert.equal(php[0].language, 'php');
    assert.equal(php[0].category, 'syntax');
    assert.equal(php[0].line, 14);

    const ansi = parseTerminalOutput(stripAnsi(fixtures.jsAnsiColored));
    assert.equal(ansi[0].errorType, 'ReferenceError');
    assert.equal(ansi[0].filePath, '/home/dev/project/src/auth.js');
    assert.equal(ansi[0].line, 9);
});

test('17 & 20. Unknown error formats and errors without source locations', () => {
    const noLoc = parseTerminalOutput(fixtures.unknownFormatNoLocation);
    assert.equal(noLoc.length, 1);
    assert.equal(noLoc[0].language, 'unknown');
    assert.equal(noLoc[0].filePath, null);
    assert.equal(noLoc[0].line, null);
    assert.equal(noLoc[0].column, null);

    const withLoc = parseTerminalOutput(fixtures.unknownFormatWithLocation);
    assert.equal(withLoc.length, 1);
    assert.equal(withLoc[0].filePath, 'config/app.yaml');
    assert.equal(withLoc[0].line, 19);
    assert.equal(withLoc[0].column, 3);
});
