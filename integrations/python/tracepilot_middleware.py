"""
TracePilot Python middleware (zero external dependencies — stdlib only).

Supports:
  - FastAPI / Starlette (ASGI): TracePilotASGIMiddleware
  - Flask / Django (WSGI): TracePilotWSGIMiddleware
  - Direct helper: report_http_error(...)

Captures HTTP error responses (status >= 400) without altering responses,
business logic, or request handling, and never logs request bodies or
Authorization / Cookie headers.
"""

from __future__ import annotations

import json
import os
import threading
import traceback
import urllib.request
from typing import Any, Callable, Dict, Optional

DEFAULT_COLLECTOR_URL = "http://127.0.0.1:47832/__tracepilot/event"


def _extract_error_message(body_bytes: bytes, status_code: int) -> str:
    text = body_bytes.decode("utf-8", errors="replace").strip()
    if not text:
        return f"HTTP {status_code}"
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            if isinstance(data.get("error"), str) and data["error"].strip():
                return data["error"].strip()
            if isinstance(data.get("message"), str) and data["message"].strip():
                return data["message"].strip()
            detail = data.get("detail")
            if isinstance(detail, str) and detail.strip():
                return detail.strip()
            if isinstance(detail, list) and detail:
                first = detail[0]
                if isinstance(first, dict) and first.get("msg"):
                    return str(first["msg"])
    except Exception:
        pass
    return text[:300]


def _extract_app_frame(tb_text: Optional[str]) -> Optional[Dict[str, Any]]:
    if not tb_text:
        return None
    frames = []
    for line in tb_text.splitlines():
        line = line.strip()
        if line.startswith('File "') and ", line " in line:
            if "site-packages" in line or "tracepilot_middleware.py" in line:
                continue
            try:
                path_part, rest = line[6:].split('", line ', 1)
                line_num = int(rest.split(",", 1)[0].strip())
                frames.append({"filePath": path_part, "line": line_num, "column": None})
            except Exception:
                continue
    return frames[-1] if frames else None


def report_http_error(
    *,
    method: str,
    endpoint: str,
    status_code: int,
    message: str,
    framework: str = "python",
    raw_error: Optional[str] = None,
    file_path: Optional[str] = None,
    line: Optional[int] = None,
    collector_url: Optional[str] = None,
    token: Optional[str] = None,
) -> None:
    """Send a single HTTP error event to TracePilot asynchronously (non-blocking)."""
    if status_code < 400:
        return

    url = collector_url or os.environ.get("TRACEPILOT_URL") or DEFAULT_COLLECTOR_URL
    auth_token = token if token is not None else os.environ.get("TRACEPILOT_TOKEN", "")

    payload: Dict[str, Any] = {
        "language": "python",
        "framework": framework,
        "method": method.upper(),
        "endpoint": endpoint or "/",
        "statusCode": int(status_code),
        "message": message,
        "filePath": file_path,
        "line": line,
        "column": None,
        "expectedFailure": 400 <= status_code < 500,
        "rawError": raw_error or message,
    }

    def _send() -> None:
        try:
            body = json.dumps(payload).encode("utf-8")
            headers = {"Content-Type": "application/json"}
            if auth_token:
                headers["x-tracepilot-token"] = auth_token
            req = urllib.request.Request(url, data=body, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=1.0):
                pass
        except Exception:
            # Never break the user's backend if TracePilot is closed.
            pass

    threading.Thread(target=_send, daemon=True).start()


class TracePilotASGIMiddleware:
    """ASGI middleware compatible with FastAPI and Starlette."""

    def __init__(
        self,
        app: Callable,
        collector_url: Optional[str] = None,
        token: Optional[str] = None,
        framework: str = "fastapi",
    ) -> None:
        self.app = app
        self.collector_url = collector_url
        self.token = token
        self.framework = framework

    async def __call__(self, scope: Dict[str, Any], receive: Callable, send: Callable) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        method = scope.get("method", "GET")
        endpoint = scope.get("path", "/")
        status_code = 200
        body_chunks = bytearray()
        max_capture = 16 * 1024

        async def wrapped_send(message: Dict[str, Any]) -> None:
            nonlocal status_code
            if message.get("type") == "http.response.start":
                status_code = int(message.get("status", 200))
            elif message.get("type") == "http.response.body" and status_code >= 400:
                chunk = message.get("body", b"")
                if chunk and len(body_chunks) < max_capture:
                    body_chunks.extend(chunk[: max_capture - len(body_chunks)])
            await send(message)

        try:
            await self.app(scope, receive, wrapped_send)
        except Exception as exc:
            tb = traceback.format_exc()
            frame = _extract_app_frame(tb)
            report_http_error(
                method=method,
                endpoint=endpoint,
                status_code=500,
                message=str(exc) or exc.__class__.__name__,
                framework=self.framework,
                raw_error=tb,
                file_path=frame["filePath"] if frame else None,
                line=frame["line"] if frame else None,
                collector_url=self.collector_url,
                token=self.token,
            )
            raise

        if status_code >= 400:
            raw_text = bytes(body_chunks).decode("utf-8", errors="replace")
            report_http_error(
                method=method,
                endpoint=endpoint,
                status_code=status_code,
                message=_extract_error_message(bytes(body_chunks), status_code),
                framework=self.framework,
                raw_error=raw_text or f"{method} {endpoint} -> HTTP {status_code}",
                collector_url=self.collector_url,
                token=self.token,
            )


class TracePilotWSGIMiddleware:
    """WSGI middleware compatible with Flask and Django."""

    def __init__(
        self,
        app: Callable,
        collector_url: Optional[str] = None,
        token: Optional[str] = None,
        framework: str = "wsgi",
    ) -> None:
        self.app = app
        self.collector_url = collector_url
        self.token = token
        self.framework = framework

    def __call__(self, environ: Dict[str, Any], start_response: Callable) -> Any:
        method = environ.get("REQUEST_METHOD", "GET")
        endpoint = environ.get("PATH_INFO", "/")
        status_holder = {"code": 200}

        def wrapped_start_response(status: str, headers: Any, exc_info: Any = None) -> Any:
            try:
                status_holder["code"] = int(status.split(" ", 1)[0])
            except Exception:
                pass
            return start_response(status, headers, exc_info)

        try:
            response_iter = self.app(environ, wrapped_start_response)
        except Exception as exc:
            tb = traceback.format_exc()
            frame = _extract_app_frame(tb)
            report_http_error(
                method=method,
                endpoint=endpoint,
                status_code=500,
                message=str(exc) or exc.__class__.__name__,
                framework=self.framework,
                raw_error=tb,
                file_path=frame["filePath"] if frame else None,
                line=frame["line"] if frame else None,
                collector_url=self.collector_url,
                token=self.token,
            )
            raise

        status_code = status_holder["code"]
        if status_code < 400:
            return response_iter

        captured = bytearray()
        chunks = []
        for chunk in response_iter:
            chunks.append(chunk)
            if len(captured) < 16 * 1024:
                captured.extend(chunk[: 16 * 1024 - len(captured)])

        if hasattr(response_iter, "close"):
            response_iter.close()

        raw_text = bytes(captured).decode("utf-8", errors="replace")
        report_http_error(
            method=method,
            endpoint=endpoint,
            status_code=status_code,
            message=_extract_error_message(bytes(captured), status_code),
            framework=self.framework,
            raw_error=raw_text or f"{method} {endpoint} -> HTTP {status_code}",
            collector_url=self.collector_url,
            token=self.token,
        )
        return chunks
