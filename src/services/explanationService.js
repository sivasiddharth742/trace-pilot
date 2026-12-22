'use strict';

/**
 * Rule-based error explanation engine.
 * Converts technical compiler, diagnostic, and runtime errors into clear,
 * plain-English explanations without requiring AI, network calls, or API keys.
 *
 * Each rule returns:
 *   - category: normalized category ('syntax' | 'type' | 'compile' | 'runtime' | 'network' | 'database' | 'config')
 *   - explanation: simple description of what happened
 *   - possibleCause: cautious note on why it may have happened (never stated as a guarantee)
 *   - suggestion: practical next step to investigate or fix
 */
const EXPLANATION_RULES = [
    // --- Missing quotation mark / unterminated string literal ---
    {
        match: /unterminated string literal|unterminated string|EOL while scanning string literal|missing terminating ['"] character|string literal is not terminated/i,
        build: () => ({
            category: 'syntax',
            errorType: 'SyntaxError',
            explanation: 'A text string appears to be missing its closing quotation mark.',
            possibleCause:
                'A single quote (\'), double quote ("), or backtick (`) may have been opened without a matching closing quote on the same line.',
            suggestion:
                'Add the matching closing quotation mark at the end of the string (for example: console.log(\'Hello World\');).'
        })
    },
    // --- Invalid or unexpected token (often missing quote/comma/bracket in JS) ---
    {
        match: /Invalid or unexpected token/i,
        build: (_m, context) => {
            const looksLikeString = /['"`][^'"`\n]*\)/.test(context.rawError || '');
            return {
                category: 'syntax',
                errorType: 'SyntaxError',
                explanation: looksLikeString
                    ? 'The line appears to contain an unclosed string literal or unexpected character.'
                    : 'The parser encountered a character or symbol it did not expect here.',
                possibleCause: looksLikeString
                    ? 'A quotation mark may have been left open before the closing parenthesis or semicolon.'
                    : 'There may be a typo, unclosed quotation mark, missing operator, or stray character.',
                suggestion: looksLikeString
                    ? 'Check that every opened quote (\', ", or `) has a matching closing quote.'
                    : 'Inspect the highlighted character and the code immediately before it for missing quotes or punctuation.'
            };
        }
    },
    // --- Missing closing parenthesis ---
    {
        match: /expected ['"]?\)['"]?|missing \) after argument list|unclosed ['"]?\(['"]?|'?\('? was never closed/i,
        build: () => ({
            category: 'syntax',
            errorType: 'SyntaxError',
            explanation: 'A closing parenthesis ")" appears to be missing.',
            possibleCause:
                'A function call, condition, or grouped expression may have opened "(" without a matching ")".',
            suggestion: 'Count the opening "(" and closing ")" symbols around this line and add the missing ")".'
        })
    },
    // --- Missing closing bracket ---
    {
        match: /expected ['"]?\]['"]?|'?\['? was never closed|missing \]/i,
        build: () => ({
            category: 'syntax',
            errorType: 'SyntaxError',
            explanation: 'A closing square bracket "]" appears to be missing.',
            possibleCause: 'An array literal or index expression may have opened "[" without a matching "]".',
            suggestion: 'Check arrays and bracketed lookups around this line and close the matching "[".'
        })
    },
    // --- Missing closing curly brace ---
    {
        match: /expected ['"]?\}['"]?|'?'?\{'? was never closed|unexpected end of input|reached end of file while parsing|missing \}/i,
        build: () => ({
            category: 'syntax',
            errorType: 'SyntaxError',
            explanation: 'A block, object, or function appears to be missing a closing curly brace "}".',
            possibleCause: 'An opening "{" may not have a matching "}" later in the code.',
            suggestion: 'Check the nearest function, if-statement, loop, or object block and add the missing "}".'
        })
    },
    // --- Missing semicolon (Java / C / C++ / C# / Rust) ---
    {
        match: /';' expected|expected ';'|CS1002/i,
        build: () => ({
            category: 'compile',
            explanation: 'A semicolon ";" appears to be missing at the end of a statement.',
            possibleCause: 'The compiler reached the next token or line break before seeing the statement terminator.',
            suggestion: 'Check the end of this line (or the line immediately above it) and add a semicolon if needed.'
        })
    },
    // --- Missing comma ---
    {
        match: /',' expected|expected ','|expecting comma/i,
        build: () => ({
            category: 'syntax',
            explanation: 'A comma "," appears to be missing between items.',
            possibleCause: 'Two elements in a list, object, array, or function parameter list may be adjacent without a comma.',
            suggestion: 'Insert a comma between adjacent entries on or just above this line.'
        })
    },
    // --- JavaScript ReferenceError / Python NameError / Go undefined / Rust E0425 ---
    {
        match: /^([A-Za-z_$][\w$]*) is not defined|name '([^']+)' is not defined|undefined:\s*([A-Za-z_][\w]*)|cannot find value `([^`]+)` in this scope|undeclared identifier/i,
        build: (match) => {
            const name = match[1] || match[2] || match[3] || match[4] || null;
            const target = name ? `"${name}"` : 'this variable or identifier';
            return {
                category: 'runtime',
                explanation: `The code references ${target}, which has not been declared or is not in scope here.`,
                possibleCause:
                    'It may be misspelled, missing an import/declaration, or defined inside a different block or function.',
                suggestion: name
                    ? `Declare, import, or pass "${name}" into this scope before using it, and check for spelling or casing differences.`
                    : 'Check spelling, imports, and whether the variable is defined in this scope.'
            };
        }
    },
    // --- Property access on undefined / null ---
    {
        match: /Cannot read propert(?:y|ies) of (undefined|null)(?: \(reading ['"]([^'"]+)['"]\))?/i,
        build: (match) => {
            const kind = match[1].toLowerCase();
            const prop = match[2];
            return {
                category: 'runtime',
                explanation: prop
                    ? `The application tried to access the "${prop}" property on a value that is currently ${kind}.`
                    : `The application tried to read a property on a value that is currently ${kind}.`,
                possibleCause:
                    'An object, API response, database query result, or function argument may not have been populated before this line ran.',
                suggestion: prop
                    ? `Check that the object exists before accessing ".${prop}" (for example: use an if-check or optional chaining like obj?.${prop}).`
                    : 'Verify that the object is initialized and not null/undefined before accessing its properties.'
            };
        }
    },
    // --- NullPointerException / NullReferenceException / nil pointer ---
    {
        match: /NullPointerException|NullReferenceException|nil pointer dereference|AttributeError: 'NoneType' object/i,
        build: () => ({
            category: 'runtime',
            explanation: 'The application tried to use an object or reference that is currently null / None / nil.',
            possibleCause: 'A lookup, initialization, or function return may have produced an empty value.',
            suggestion: 'Add a null/None/nil check before calling methods or accessing fields on this value.'
        })
    },
    // --- Port already in use ---
    {
        match: /EADDRINUSE|address already in use/i,
        build: (match, context) => {
            const portMatch = (context.message || '').match(/(?::|port\s+)(\d{2,5})\b/i);
            const portLabel = portMatch ? `port ${portMatch[1]}` : 'this network port';
            return {
                category: 'network',
                explanation: `The server could not start because ${portLabel} is already in use by another process.`,
                possibleCause: 'A previous instance of your server or another application may still be running.',
                suggestion: portMatch
                    ? `Stop the process currently listening on port ${portMatch[1]}, or configure your app to use a different port.`
                    : 'Stop the existing server process or change the configured port.'
            };
        }
    },
    // --- Database / network connection refused ---
    {
        match: /ECONNREFUSED|Connection refused|could not connect to server|connect ECONNREFUSED|MongoNetworkError|MongoServerSelectionError|Can't connect to MySQL/i,
        build: () => ({
            category: 'database',
            explanation: 'The application could not connect to a target server or database.',
            possibleCause:
                'The database or remote service may be stopped, running on a different host/port, or blocked by a firewall.',
            suggestion:
                'Confirm the service/database is running and double-check the host, port, and connection settings.'
        })
    },
    // --- SQL errors ---
    {
        match: /SQLSTATE|syntax error at or near|SQLITE_ERROR|ER_PARSE_ERROR|ER_NO_SUCH_TABLE|relation ["']?[^"']+["']? does not exist|unknown column/i,
        build: () => ({
            category: 'database',
            explanation: 'The database rejected a SQL query.',
            possibleCause:
                'A table or column name may be misspelled, migrations may not have been run, or the SQL syntax may be invalid.',
            suggestion:
                'Inspect the query text, verify table/column names against your schema, and ensure pending database migrations are applied.'
        })
    },
    // --- Module / package / header not found ---
    {
        match: /Cannot find (?:module|package) ['"]([^'"]+)['"]|ModuleNotFoundError: No module named ['"]([^'"]+)['"]|No module named ['"]([^'"]+)['"]|No such file or directory.*?\.(?:h|hpp)/i,
        build: (match) => {
            const mod = match[1] || match[2] || match[3] || null;
            const label = mod ? `"${mod}"` : 'the requested module or header file';
            return {
                category: 'config',
                explanation: `The required module or import ${label} could not be found.`,
                possibleCause:
                    'The package may not be installed in the current environment, or the relative import path may be wrong.',
                suggestion: mod
                    ? `Verify the import path for "${mod}" or install the missing dependency using your project's package manager.`
                    : 'Check the import/include path and verify the required library is installed.'
            };
        }
    },
    // --- File not found (ENOENT / FileNotFoundError) ---
    {
        match: /ENOENT|no such file or directory|FileNotFoundError/i,
        build: () => ({
            category: 'runtime',
            explanation: 'A file or directory referenced by the code could not be found.',
            possibleCause:
                'The path may be misspelled, relative to a different working directory, or the file may not have been created yet.',
            suggestion: 'Double-check the file path and confirm the command is running from the expected working directory.'
        })
    },
    // --- Missing environment variable ---
    {
        match: /missing (?:required )?env(?:ironment)?\s+var(?:iable)?|env(?:ironment)?\s+var(?:iable)?\s+.*?(?:not set|undefined|missing)|KeyError:\s*['"]([A-Z][A-Z0-9_]+)['"]/i,
        build: (match) => {
            const varName = match[1] || null;
            return {
                category: 'config',
                explanation: varName
                    ? `The environment variable "${varName}" appears to be missing.`
                    : 'A required environment variable appears to be missing or unset.',
                possibleCause: 'A local .env file may be missing, not loaded yet, or lacking this variable.',
                suggestion:
                    'Check your environment configuration and confirm required variable names are defined before starting the app (never commit real secrets).'
            };
        }
    },
    // --- Firebase Authentication errors (e.g. Fishley backend 401) ---
    {
        match: /firebase.*id token has expired|id-token-expired|firebase.*token.*expired/i,
        build: () => ({
            category: 'api',
            errorType: 'Unauthorized',
            explanation: 'The request used an expired Firebase authentication ID token.',
            possibleCause:
                'Firebase ID tokens typically expire after 1 hour. The client (Postman, browser, or frontend) may still be sending a cached token.',
            suggestion:
                'Refresh the Firebase ID token (for example: call user.getIdToken(true) on the client or generate a fresh token in Postman) and retry the request.'
        })
    },
    {
        match: /firebase.*(id token.*revoked|invalid.*id token|id-token-revoked|argument-error)/i,
        build: () => ({
            category: 'api',
            errorType: 'Unauthorized',
            explanation: 'The Firebase authentication token was rejected as invalid or revoked.',
            possibleCause:
                'The token may belong to a different Firebase project, be malformed, or have been revoked.',
            suggestion:
                'Verify the client and backend use the same Firebase project configuration and retry with a newly issued token.'
        })
    },
    // --- Authentication / Authorization errors ---
    {
        match: /\b(401|403)\b.*\b(unauthorized|forbidden)|authentication failed|invalid credentials|access denied for user|jwt expired|invalid token/i,
        build: (_m, context) => ({
            category: context.category === 'api' ? 'api' : 'runtime',
            explanation:
                context.statusCode === 403
                    ? 'The server understood the request but denied access to this resource.'
                    : 'An authentication or authorization check failed.',
            possibleCause:
                'Credentials or tokens may be missing, expired, malformed, or lacking permission for the requested resource.',
            suggestion:
                'Verify that the expected credentials or token are supplied and valid (without printing sensitive values in logs).'
        })
    },
    // --- Network timeout / DNS failure ---
    {
        match: /ENOTFOUND|ETIMEDOUT|ECONNRESET|getaddrinfo/i,
        build: () => ({
            category: 'network',
            explanation: 'A network request failed because the host could not be reached or the connection timed out.',
            possibleCause: 'The hostname may be incorrect, the remote server may be down, or network access may be interrupted.',
            suggestion: 'Check the URL/hostname, your internet connection, and whether the remote service is responding.'
        })
    },
    // --- Unhandled Promise Rejection ---
    {
        match: /UnhandledPromiseRejection|unhandled promise rejection/i,
        build: () => ({
            category: 'runtime',
            explanation: 'An asynchronous operation failed without an error handler.',
            possibleCause: 'An async function or Promise rejected without a surrounding try/catch block or .catch() handler.',
            suggestion: 'Wrap the awaited call in try/catch or attach a .catch(...) handler to handle the failure cleanly.'
        })
    },
    // --- TypeScript assignability mismatch ---
    {
        match: /TS2322|Type ['"].+['"] is not assignable to type ['"].+['"]/i,
        build: () => ({
            category: 'type',
            explanation: 'A value was used where TypeScript expects a different data type.',
            possibleCause: 'The variable, return value, or function argument does not match its declared type.',
            suggestion: 'Check the expected type and update either the value or the type annotation.'
        })
    },
    // --- Generic DNS / HTTP / permission error ---
    {
        match: /EACCES|EPERM|permission denied/i,
        build: () => ({
            category: 'runtime',
            explanation: 'The operation was blocked due to insufficient permissions.',
            possibleCause: 'The file, directory, or port may be locked by another process or require elevated permissions.',
            suggestion: 'Check file ownership, close programs holding a lock on the file, or use a non-privileged port (above 1024).'
        })
    },
    // --- Division by zero ---
    {
        match: /ZeroDivisionError|division by zero|ArithmeticException.*\/ by zero/i,
        build: () => ({
            category: 'runtime',
            explanation: 'The program attempted to divide a number by zero.',
            possibleCause: 'A denominator variable evaluated to 0 at runtime.',
            suggestion: 'Validate that the divisor is not zero before performing the division.'
        })
    },
    // --- Indentation error (Python) ---
    {
        match: /IndentationError|TabError|unexpected indent/i,
        build: () => ({
            category: 'syntax',
            explanation: 'The code indentation is inconsistent or unexpected.',
            possibleCause: 'Spaces and tabs may be mixed, or a block line may be indented further than expected.',
            suggestion: 'Use consistent indentation (typically 4 spaces per level in Python) across this block.'
        })
    }
];

/**
 * Convert a technical error into a simple, beginner-friendly explanation bundle.
 * Never fabricates certainty — causes and suggestions are framed as possibilities.
 * @param {{ language?: string, category?: string, errorType?: string, code?: string|null, message?: string, rawError?: string }} context
 * @returns {{ category: string, errorType: string, explanation: string, possibleCause: string, suggestion: string }}
 */
function explainError(context = {}) {
    const combinedText = [context.errorType || '', context.code || '', context.message || ''].join(' ');

    for (const rule of EXPLANATION_RULES) {
        const match = combinedText.match(rule.match);
        if (match) {
            const result = rule.build(match, context);
            return {
                category: result.category || context.category || 'runtime',
                errorType: context.errorType || result.errorType || 'Error',
                explanation: result.explanation,
                possibleCause: result.possibleCause,
                suggestion: result.suggestion
            };
        }
    }

    // Fallback when no specialized rule matches: provide clean HTTP status explanations for API errors.
    if (context.category === 'api' && typeof context.statusCode === 'number') {
        return explainHttpStatus(context);
    }

    // Fallback when no specialized rule matches: keep the original message clear and honest.
    const cleanMessage = (context.message || 'An error was reported.').trim();
    const isWarning = context.category === 'warning';
    return {
        category: context.category || 'runtime',
        errorType: context.errorType || (isWarning ? 'Warning' : 'Error'),
        explanation: cleanMessage,
        possibleCause:
            'TracePilot did not match a specific plain-English rule for this message. Inspect the full details and surrounding code.',
        suggestion:
            'Click "Go to Error" to review the source line or "View Full Details" to read the complete original output.'
    };
}

/**
 * Provide a plain-English fallback explanation for HTTP status codes when
 * no more specific message rule matched.
 * @param {object} context
 * @returns {{ category: string, errorType: string, explanation: string, possibleCause: string, suggestion: string }}
 */
function explainHttpStatus(context) {
    const code = context.statusCode;
    const msg = (context.message || '').trim();
    const presets = {
        400: {
            errorType: 'Bad Request',
            possibleCause: 'The request payload, parameters, or headers may be missing required fields or formatted unexpectedly.',
            suggestion: 'Compare the request body and query parameters against the endpoint validation rules.'
        },
        401: {
            errorType: 'Unauthorized',
            possibleCause: 'Authentication credentials or an access token may be missing, expired, or invalid.',
            suggestion: 'Verify the Authorization header or refresh your authentication token before retrying.'
        },
        403: {
            errorType: 'Forbidden',
            possibleCause: 'The authenticated user may lack the required role or permission for this endpoint.',
            suggestion: 'Check role/permission guards and verify the account has access to the requested resource.'
        },
        404: {
            errorType: 'Not Found',
            possibleCause: 'The route path may be misspelled or the requested record ID may not exist.',
            suggestion: 'Confirm the HTTP method, endpoint URL, and resource identifier.'
        },
        409: {
            errorType: 'Conflict',
            possibleCause: 'The request conflicts with existing server state (such as a duplicate unique field).',
            suggestion: 'Check for duplicate records or concurrent updates before retrying.'
        },
        422: {
            errorType: 'Validation Error',
            possibleCause: 'The request reached the backend, but one or more fields failed input validation.',
            suggestion: 'Inspect the validation message in Full Details and correct the invalid request field(s).'
        },
        429: {
            errorType: 'Too Many Requests',
            possibleCause: 'The client exceeded the server rate limit.',
            suggestion: 'Wait briefly before retrying or review rate-limiting settings during local testing.'
        },
        500: {
            errorType: 'Internal Server Error',
            possibleCause: 'An unhandled exception or unexpected backend failure occurred while handling this request.',
            suggestion: 'Inspect the backend logs or Full Details stack trace to pinpoint the failing code path.'
        },
        502: {
            errorType: 'Bad Gateway',
            possibleCause: 'The upstream backend service may be offline, restarting, or returning an invalid response.',
            suggestion: 'Check that the target backend server is running and reachable.'
        },
        503: {
            errorType: 'Service Unavailable',
            possibleCause: 'The server or a required dependency (such as a database) may be temporarily unavailable.',
            suggestion: 'Verify service health and dependent database/cache connections.'
        },
        504: {
            errorType: 'Gateway Timeout',
            possibleCause: 'The upstream service did not respond before the timeout expired.',
            suggestion: 'Check for slow queries, deadlocks, or unreachable downstream services.'
        }
    };

    const preset = presets[code] || {
        errorType: context.errorType || `HTTP ${code}`,
        possibleCause: `The backend returned HTTP status ${code} for this request.`,
        suggestion: 'Review the response message and Full Details for more context.'
    };

    return {
        category: 'api',
        errorType: context.errorType || preset.errorType,
        explanation: msg || `The backend responded with HTTP ${code} (${preset.errorType}).`,
        possibleCause: preset.possibleCause,
        suggestion: preset.suggestion
    };
}

module.exports = { explainError };
