# TracePilot Backend API Integrations

TracePilot includes lightweight, zero-dependency, opt-in adapters that send handled HTTP error responses (`4xx` / `5xx`) to TracePilot's localhost collector (`http://127.0.0.1:47832/__tracepilot/event`).

All adapters:
- Preserve business logic, status codes, and response bodies.
- Never throw or block your backend if TracePilot is closed.
- Never log `Authorization` headers, cookies, or request bodies.

| Backend | File | Verification Status |
|---|---|---|
| Node.js / Express | `integrations/express/tracepilotExpress.js` | **Verified** via live HTTP integration tests |
| Python (FastAPI / Starlette / Flask / Django) | `integrations/python/tracepilot_middleware.py` | **Verified** via live Python 3.14 HTTP integration tests |
| PHP / Laravel | `integrations/php/TracePilotMiddleware.php` | Adapter template (PHP runtime not installed locally during testing) |
| Java / Spring Boot | `integrations/java/TracePilotFilter.java` | Adapter template (Java runtime not installed locally during testing) |

## Node.js / Express Example (e.g. Fishley Backend — no Wave ORM changes needed)

Copy `integrations/express/tracepilotExpress.js` into your project and add one line before your routes:

```javascript
const { tracepilotExpress, tracepilotExpressErrorHandler } = require('./tracepilotExpress');

// Optional: set TRACEPILOT_TOKEN if you configured tracepilot.apiMonitorToken in settings.
app.use(tracepilotExpress());

// Your existing routes (e.g. GET /api/roles) remain completely untouched.

// Optional: attach before your final Express error handler to capture thrown stack frames.
app.use(tracepilotExpressErrorHandler());
```

## Python Example (FastAPI / Flask / Django)

Copy `integrations/python/tracepilot_middleware.py` into your project:

```python
# FastAPI / Starlette
from tracepilot_middleware import TracePilotASGIMiddleware
app.add_middleware(TracePilotASGIMiddleware)

# Flask / Django (WSGI)
from tracepilot_middleware import TracePilotWSGIMiddleware
app.wsgi_app = TracePilotWSGIMiddleware(app.wsgi_app, framework="flask")
```

## Optional Language-Independent HTTP Proxy

If you do not want to add middleware yet, run **`TracePilot: Start HTTP Monitoring Proxy`**, enter your backend URL (e.g. `http://127.0.0.1:3000`), and send Postman/frontend requests to `http://127.0.0.1:47833`.

> **Limitation:** The proxy captures HTTP status codes and JSON error messages for any language, but it cannot know the backend source file or line number without a framework adapter.
