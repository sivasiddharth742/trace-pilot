# TracePilot

**TracePilot** — A universal debugging extension that detects, explains, and pinpoints errors across programming languages, with direct navigation to source code. Built with AI assistance.

> **Status:** v0.2.0 — Plain JavaScript & Node.js, zero runtime dependencies, MIT licensed.

---

## Why TracePilot Was Created

Error messages and stack traces are often noisy, deeply nested, and full of internal framework frames. Whether you miss a quotation mark in your first `Hello World` program or hit a `TypeError` inside a backend API route, TracePilot helps you immediately answer:

- **What** happened?
- **Where** did it happen (file, line, and column)?
- **Why** might it have happened?
- **How** can you investigate or fix it?

---

## Features

### Implemented in v0.2.0

- **System A — Automatic Workspace Error Scanning**
  - Activates automatically when a folder or multi-root workspace opens and scans all published IDE diagnostics right away.
  - Monitors the full file lifecycle: newly created files (`onDidCreateFiles`), opened documents (`onDidOpenTextDocument`), unsaved edits (`onDidChangeTextDocument`), saves (`onDidSaveTextDocument`), renames (`onDidRenameFiles`), deletions (`onDidDeleteFiles`), and workspace folder changes (`onDidChangeWorkspaceFolders`).
  - Performs a bounded, cancellable background warmup (`tracepilot.enableWorkspaceWarmup`, capped at `maxWarmupFiles = 50`, skipping `node_modules`, `.git`, `dist`, `build`, `.venv`, etc.) so lazy language servers publish diagnostics without opening tabs or executing code.
- **System B — Universal Backend API Error Monitoring**
  - Localhost-only HTTP collector (`127.0.0.1:47832/__tracepilot/event`, optional `x-tracepilot-token` header, 64 KB limit, zero header/body logging).
  - Optional localhost-only HTTP monitoring proxy (`127.0.0.1:47833`, off by default, plain HTTP only — no TLS interception, no certs, streams responses untouched).
  - Ready-to-use zero-dependency adapters in `integrations/`:
    - **Express** (`integrations/express/tracepilotExpress.js`) — **verified live** with handled `401` Firebase token expiration & `500` stack-trace tests.
    - **Python ASGI/WSGI** (`integrations/python/tracepilot_middleware.py`) — **verified live** with Python 3.14 `422` validation tests.
    - **PHP / Laravel** (`integrations/php/TracePilotMiddleware.php`) — adapter template (PHP runtime not installed locally).
    - **Java / Spring Boot** (`integrations/java/TracePilotFilter.java`) — adapter template (Java runtime not installed locally).
  - Unified error model distinguishes expected `4xx` failures from unexpected `5xx` server crashes and keeps `responseHandlerLocation` separate from `rootCauseLocation`.
  - Updated Activity Bar panel showing **Workspace name**, **Code Errors**, **Runtime Errors**, **API Errors**, **Warnings**, category filter tabs (`All` | `Code` | `Runtime` | `API`), live status for all monitors, and `API Setup` button.

### Implemented in v0.1.0

- **Real-Time Code Diagnostics (No App Run Required)**
  - Reuses existing IDE language servers via `vscode.languages.getDiagnostics()`, `onDidChangeDiagnostics()`, `onDidChangeActiveTextEditor()`, and `onDidChangeTextDocument()`.
  - Does **not** create duplicate red underlines or replace native language diagnostics.
  - Debounced updates and automatic removal when errors are fixed.
- **Runtime Error Detection**
  - Uses terminal shell integration APIs (`onDidStartTerminalShellExecution`, `TerminalShellExecution.read()`) automatically when supported by the host IDE.
  - Includes a built-in fallback command **`TracePilot: Run Application`** that spawns commands such as `npm run dev`, `node server.js`, `python main.py`, `java Main`, `go run main.go`, or `cargo run` inside a monitored IDE terminal tab capturing both `stdout` and `stderr`.
  - Handles multiline errors, fragmented output, ANSI escape sequences, repeated errors (`×N`), and long-running backend servers.
- **Shared Universal Error Engine**
  - Both real-time diagnostics and runtime errors normalize into a single error model with bounded session history (`maxRuntimeErrors`, default 100).
  - Prefers verified source files inside your workspace over `node_modules` / dependency frames while preserving the original reported frame separately.
- **Multi-Language Runtime / Compiler Parsers**
  - JavaScript & Node.js
  - TypeScript (`tsc`)
  - Python tracebacks & syntax errors
  - Java (`javac` & JVM exceptions)
  - C / C++ (GCC, Clang, MSVC)
  - C# (`dotnet build` & .NET exceptions)
  - Go (compiler & panics)
  - Rust (`rustc`/`cargo` & panics)
  - PHP (parse/fatal/warning/notice & stack traces)
  - Generic fallback parser for unknown formats (never fabricates locations)
- **Exact Source Code Navigation**
  - Single shared navigation service for all languages.
  - Handles Windows paths, Linux paths, relative paths, `file://` URLs, and multi-root workspaces.
  - Prompts before opening files outside the current workspace.
- **Rule-Based Simple Error Explanations (No AI / No API Keys Required)**
  - Converts common syntax, type, runtime, database, SQL, network, port-in-use, module-not-found, missing-env, and auth errors into plain English.
  - Clearly separates **Original Error**, **Simple Explanation**, **Possible Cause**, and **Suggested Fix**.
- **Dedicated Activity Bar Panel & Full Details View**
  - Clean native-themed light/dark UI built with plain HTML, CSS, and vanilla JavaScript.
  - Displays totals (Errors, Warnings, Live Code, Runtime), filters, **Go to Error**, **View Full Details**, **Copy for AI**, **Dismiss**, **Clear**, **Run App**, and **Analyze Text**.
- **Editor Highlighting & Hover**
  - Subtle red/yellow line highlighting for runtime errors and hover explanations with quick links to **View Full Details** and **Copy for AI**.
- **Privacy-First Optional AI Integration**
  - **Copy Error Context for AI** copies a clean, secret-redacted snippet and error summary to your clipboard so you can paste it into your existing AI assistant. Never uploads code automatically.

### Planned for Future Versions (Not Yet Implemented)

- Frontend live preview inside the IDE
- Vue, React, Nuxt, and Angular visual component error detection
- Highlighting broken UI components and click-to-source navigation
- Direct optional integration with compatible IDE AI assistant APIs / MCP

---

## Screenshots / Demo

> *Placeholder: Screenshots and short GIF demos of the TracePilot Activity Bar panel, real-time syntax error card, and backend runtime error navigation will be added after initial Antigravity visual verification.*

---

## Supported Programming Languages & Requirements

| Language | Real-Time Detection | Runtime / Compiler Parsing | Notes |
| --- | --- | --- | --- |
| JavaScript / Node.js | Built into VS Code / Antigravity | Yes | Stack traces, syntax, module, port, DB errors |
| TypeScript | Built into VS Code / Antigravity | Yes | `tsc` diagnostics (`TSxxxx`) |
| Python | Requires Python language extension (e.g. Pylance / Pyright) | Yes | Tracebacks, `SyntaxError`, `IndentationError` |
| Java | Requires Java language extension (e.g. Language Support for Java) | Yes | `javac` & JVM stack traces |
| C / C++ | Requires C/C++ language extension (e.g. clangd / C/C++) | Yes | GCC, Clang, MSVC |
| C# | Requires C# language extension (e.g. C# Dev Kit / OmniSharp) | Yes | `dotnet build` & .NET exceptions |
| Go | Requires Go language extension | Yes | Compiler errors & runtime panics |
| Rust | Requires `rust-analyzer` extension | Yes | `cargo`/`rustc` & panics |
| PHP | Requires PHP language extension | Yes | Parse, fatal, warnings & stack traces |
| Other languages | Any installed IDE diagnostic provider | Generic fallback | Conservative matching; never invents file/line |

---

## Installation (Google Antigravity / VS Code / Cursor)

### Install from VSIX

1. Open Google Antigravity (or VS Code / Cursor).
2. Open the **Extensions** sidebar (`Ctrl+Shift+X`).
3. Click the **`...`** menu at the top right of the Extensions sidebar.
4. Select **Install from VSIX...**.
5. Choose the generated file (e.g. `tracepilot-0.2.0.vsix`).
6. Reload the IDE if prompted.
7. Click the **TracePilot** icon in the Activity Bar.

---

## Usage

1. **Real-Time Errors:** Open any file and write code. TracePilot mirrors diagnostics from your IDE's active language servers into the TracePilot panel with plain-English explanations. Fix the error and it disappears automatically.
2. **Backend Runtime Errors:**
   - Run your server normally in the integrated terminal (`npm run dev`, `node server.js`, `python main.py`, `go run main.go`, `cargo run`, etc.). If your IDE supports shell integration, TracePilot monitors it automatically.
   - If shell integration is unavailable, click **Run App** in the TracePilot panel (or run `TracePilot: Run Application` from the Command Palette) and enter your command.
3. **Navigate:** Click **Go to Error** on any card (or click any stack frame inside **View Full Details**) to jump straight to the exact file, line, and column.
4. **Analyze Pasted Errors:** Run **`TracePilot: Analyze Error Text / Stack Trace`** to paste any raw error line or stack trace and explain/locate it immediately.
5. **Copy for AI:** Click **Copy for AI** to copy a redacted error report and code snippet to your clipboard.

---

## Architecture

```text
Real-Time Code Diagnostics (diagnosticDetector.js)
                     │
                     ▼
        Shared Error Engine (errorEngine.js)
                     ▲
                     │
Runtime / Terminal Errors (terminalDetector.js)
                     │
                     ▼
    Normalized Error Model (errorModel.js)
    + Rule-Based Explanations (explanationService.js)
                     │
                     ▼
        Bounded Error Store (errorStore.js)
                     │
         ┌───────────┴───────────┐
         ▼                       ▼
   Error Panel UI          Highlight & Hover
   & Full Details          Navigation Service
```

---

## Development & Testing

Requirements: **Node.js 18+** (tested on Node.js 24.14.1).

```bash
# Run automated unit and integration tests (uses Node's built-in test runner)
npm test

# Package an installable VSIX (requires @vscode/vsce via npx)
npx @vscode/vsce package --no-dependencies
```

On Windows PowerShell where script execution policy restricts `npm.ps1`, use `npm.cmd test` and `npx.cmd @vscode/vsce package --no-dependencies`.

---

## Known Limitations

- Real-time diagnostics depend on the language server or extension installed for each language. TracePilot does not bundle separate compilers.
- Automatic monitoring of existing integrated terminals depends on whether the host IDE exposes VS Code's finalized terminal shell integration APIs (`onDidStartTerminalShellExecution`). Use **`TracePilot: Run Application`** whenever automatic monitoring is unavailable.
- Plain-English explanations are rule-based and cover the most common error patterns. Unknown messages display the original text honestly without fabricating causes.
- External files outside the current workspace are never opened automatically unless you confirm the prompt or enable `tracepilot.allowExternalNavigation`.
- Frontend visual live-preview debugging, AI Auto-Fix, and Auto-Heal loops are planned for future releases and are not part of v0.2.0.
- A VS Code extension cannot inspect arbitrary HTTP traffic on localhost unless traffic passes through an opt-in backend adapter (recommended — provides source metadata) or the optional HTTP monitoring proxy (language-independent — no source line metadata).
- Background warmup opens at most `tracepilot.maxWarmupFiles` files (default `50`) to keep CPU/RAM low; larger projects rely on language servers' project-wide analysis.
- PHP and Java adapter templates are included in `integrations/` and contract-tested via JSON events, but were not executed with local PHP/Java runtimes during v0.2.0 testing.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

---

## License

MIT License — see [LICENSE](LICENSE). Copyright (c) 2026 Siva Siddharth. D.

---

## AI Assistance Disclosure

TracePilot v0.1.0 was built with AI assistance, keeping all extension code plain, readable JavaScript with zero runtime dependencies.
