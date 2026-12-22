# Changelog

All notable changes to **TracePilot** will be documented in this file.

## [0.2.0] - 2026-12-22

### Added
- Automatic workspace error scanning across `onDidOpenTextDocument`, `onDidChangeTextDocument`, `onDidSaveTextDocument`, `onDidCreateFiles`, `onDidRenameFiles`, `onDidDeleteFiles`, and `onDidChangeWorkspaceFolders`, plus bounded, cancellable background warmup skipping `node_modules`, `.git`, `dist`, `build`, and virtual environments.
- Extended unified error model (`category: 'api'`, `framework`, `method`, `endpoint`, `statusCode`, `expectedFailure`, `responseHandlerLocation`) with endpoint query-secret redaction and sensitive header redaction.
- Localhost-only backend API error collector (`src/detectors/apiMonitorServer.js`) with optional `x-tracepilot-token` auth, 64 KB limit, health endpoint, and clean socket shutdown.
- Optional localhost-only plain-HTTP monitoring proxy (`src/detectors/httpProxyServer.js`, off by default, no TLS interception, 64 KB error-body inspection cap).
- Zero-dependency backend adapters in `integrations/`: Express (live-verified), Python ASGI/WSGI (live-verified on Python 3.14), PHP/Laravel (template), Java/Spring Boot (template), and `integrations/README.md`.
- Firebase ID token expiration and HTTP status code (`400`–`504`) plain-English explanation rules.
- Updated Activity Bar panel showing workspace name, separate **Code Errors / Runtime Errors / API Errors / Warnings** counters, `API` filter tab, subsystem status lines, and **`API Setup`** button.
- New commands: `TracePilot: Toggle Backend API Monitor`, `TracePilot: Start HTTP Monitoring Proxy`, `TracePilot: Stop HTTP Monitoring Proxy`, `TracePilot: Open Backend Integration Guide`.
- New automated suites: `tests/workspaceScanning.test.js` and `tests/apiMonitoring.integration.test.js` (33 total passing tests).

## [0.1.0] - 2026-12-22

### Added
- Initial open-source plain JavaScript extension manifest (`package.json`) with Activity Bar icon, commands, views, and configuration settings.
- Shared Universal Error Engine (`src/core/errorEngine.js`), normalized error model (`src/core/errorModel.js`), and bounded session `ErrorStore` (`src/core/errorStore.js`).
- Real-time IDE diagnostics integration (`src/detectors/diagnosticDetector.js`) using official VS Code diagnostic APIs without creating duplicate underlines.
- Terminal runtime error monitoring (`src/detectors/terminalDetector.js`) with shell integration feature detection and `TracePilot: Run Application` fallback using a monitored `Pseudoterminal`.
- Multi-language parsers for JavaScript/Node.js, TypeScript, Python, Java, C/C++, C#, Go, Rust, PHP, and a conservative generic fallback parser.
- Rule-based plain-English explanation engine (`src/services/explanationService.js`) requiring no AI or API keys.
- Single shared source navigation service (`src/services/navigationService.js`) supporting Windows, Linux, relative, `file://`, and multi-root workspace paths with workspace boundary safety checks.
- Editor highlighting and hover explanations (`src/services/highlightService.js`) for detected errors.
- Optional AI context helper (`src/services/aiIntegrationService.js`) with automatic secret redaction and **Copy Error Context for AI**.
- Light/Dark theme-aware Activity Bar panel (`src/views/errorPanel.js`) and **View Full Details** view (`src/views/errorDetails.js`).
- Automated unit and integration tests using Node.js built-in test runner (`tests/`).
- Documentation: `README.md`, `CONTRIBUTING.md`, and `CHANGELOG.md`.
