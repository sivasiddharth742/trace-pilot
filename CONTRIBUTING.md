# Contributing to TracePilot

Thank you for your interest in improving **TracePilot**! We want this codebase to stay lightweight, readable, and easy for beginners and experienced developers alike to understand.

## Guiding Principles

- **Plain JavaScript only** (no TypeScript build step, no heavy UI frameworks).
- **Zero runtime dependencies** whenever possible.
- **No external network calls, databases, telemetry, or required API keys.**
- **Small, focused modules** with clear names and helpful comments.
- **Never invent error locations** — use `null` when file, line, or column information is unavailable.
- **Keep regexes commented** so contributors can quickly read what format they match.

## Getting Started

1. Clone the repository and open it in Google Antigravity, VS Code, or Cursor.
2. Run the automated test suite:
   ```bash
   npm test
   ```
   (On Windows PowerShell if `npm.ps1` is blocked, run `npm.cmd test`.)
3. Make your changes cleanly in `src/`.
4. Add or update unit tests in `tests/`.
5. Confirm all tests pass before opening a pull request.

## Adding a New Language Parser

1. Create `src/parsers/<language>Parser.js` exporting a `parse<Language>Errors(text)` function.
2. Return an array of objects containing:
   `{ language, category, severity, errorType, code, message, filePath, line, column, locations, rawError }`.
3. Register it in `src/parsers/index.js`.
4. Add realistic fixtures in `tests/fixtures/errors.json` and tests in `tests/parsers.test.js`.

## Adding a New Explanation Rule

1. Open `src/services/explanationService.js`.
2. Add a clear, non-guaranteed rule to `EXPLANATION_RULES` separating:
   - `explanation` (what happened)
   - `possibleCause` (why it might have happened)
   - `suggestion` (a practical next step)
3. Keep language beginner-friendly and concise.

## License

By contributing, you agree that your contributions will be licensed under the MIT License in [LICENSE](LICENSE).
