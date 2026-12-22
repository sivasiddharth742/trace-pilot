'use strict';

const crypto = require('crypto');
const { toDisplayPath } = require('../utils/pathUtils');

/**
 * Displays a detailed inspection view for a single TracePilot error.
 * Separates the plain-English explanation from the original technical output,
 * and allows clicking any stack frame location to jump directly to source code.
 */
class ErrorDetailsView {
    /**
     * @param {object} options
     * @param {typeof import('vscode')} options.vscode
     * @param {() => string[]} options.getWorkspaceRoots
     * @param {object} options.actions
     */
    constructor({ vscode, getWorkspaceRoots, actions }) {
        this.vscode = vscode;
        this.getWorkspaceRoots = getWorkspaceRoots;
        this.actions = actions;
        this.panel = null;
        this.currentError = null;
    }

    /**
     * Open (or reuse) the full error details tab for `errorItem`.
     * @param {object} errorItem
     */
    show(errorItem) {
        if (!errorItem) {
            return;
        }
        this.currentError = errorItem;

        if (!this.panel) {
            this.panel = this.vscode.window.createWebviewPanel(
                'tracepilot.errorDetails',
                'TracePilot: Error Details',
                this.vscode.ViewColumn.Beside,
                { enableScripts: true, localResourceRoots: [] }
            );

            this.panel.webview.onDidReceiveMessage(async (message) => {
                if (!message || !this.currentError) {
                    return;
                }
                if (message.type === 'goPrimary') {
                    await this.actions.goToLocation(this.currentError);
                    return;
                }
                if (message.type === 'goFrame' && typeof message.index === 'number') {
                    const frame = (this.currentError.locations || [])[message.index];
                    if (frame) {
                        await this.actions.goToLocation(frame);
                    }
                    return;
                }
                if (message.type === 'copyContext') {
                    await this.actions.copyContext(this.currentError.id);
                }
            });

            this.panel.onDidDispose(() => {
                this.panel = null;
                this.currentError = null;
            });
        }

        this.panel.title = `TracePilot: ${errorItem.errorType}`;
        this.panel.webview.html = this._renderHtml(errorItem);
        this.panel.reveal(this.vscode.ViewColumn.Beside, true);
    }

    _renderHtml(errorItem) {
        const nonce = crypto.randomBytes(16).toString('hex');
        const roots = this.getWorkspaceRoots();
        const primaryLocation = errorItem.filePath
            ? `${toDisplayPath(errorItem.filePath, roots)}${errorItem.line ? ` : Line ${errorItem.line}` : ''}${
                  errorItem.column ? ` : Col ${errorItem.column}` : ''
              }`
            : 'No source location reported';

        const rootCauseNote = errorItem.rootCauseLocation
            ? `<div class="note">
                 <strong>Underlying Root Cause Location:</strong>
                 <code>${escapeHtml(toDisplayPath(errorItem.rootCauseLocation.filePath, roots))}${
                     errorItem.rootCauseLocation.line ? `:${errorItem.rootCauseLocation.line}` : ''
                 }</code>
                 <div class="hint">${escapeHtml(errorItem.rootCauseLocation.note)}</div>
               </div>`
            : '';

        const responseHandlerNote = errorItem.responseHandlerLocation
            ? `<div class="note">
                 <strong>Response-Producing Handler:</strong>
                 <code>${escapeHtml(toDisplayPath(errorItem.responseHandlerLocation.filePath, roots))}${
                     errorItem.responseHandlerLocation.line ? `:${errorItem.responseHandlerLocation.line}` : ''
                 }</code>
                 <div class="hint">${escapeHtml(errorItem.responseHandlerLocation.note)}</div>
               </div>`
            : '';

        const httpBanner =
            errorItem.category === 'api'
                ? `<div style="margin: 6px 0;"><strong>Endpoint:</strong> <code>${escapeHtml(
                      `${errorItem.method || 'HTTP'} ${errorItem.endpoint || '/'}`
                  )}</code>${
                      errorItem.statusCode ? ` &nbsp;|&nbsp; <strong>Status:</strong> <code>${escapeHtml(errorItem.statusCode)}</code>` : ''
                  }${
                      errorItem.framework ? ` &nbsp;|&nbsp; <strong>Framework:</strong> <code>${escapeHtml(errorItem.framework)}</code>` : ''
                  }${
                      errorItem.expectedFailure
                          ? ' <span class="pill">expected 4xx failure</span>'
                          : errorItem.statusCode >= 500
                            ? ' <span class="pill">server error</span>'
                            : ''
                  }</div>`
                : '';

        const locationsHtml = Array.isArray(errorItem.locations) && errorItem.locations.length > 0
            ? errorItem.locations
                  .map((loc, index) => {
                      const label = `${toDisplayPath(loc.filePath, roots)}${
                          loc.line ? `:${loc.line}` : ''
                      }${loc.column ? `:${loc.column}` : ''}`;
                      const tag = loc.isPrimary
                          ? '<span class="pill primary-pill">primary</span>'
                          : loc.inWorkspace && !loc.isDependency
                            ? '<span class="pill">workspace</span>'
                            : loc.isDependency
                              ? '<span class="pill muted">dependency</span>'
                              : '';
                      const fn = loc.functionName ? ` — <code>${escapeHtml(loc.functionName)}</code>` : '';
                      return `<li class="frame">
                                <button class="link-btn" data-frame="${index}">${escapeHtml(label)}</button>${fn} ${tag}
                              </li>`;
                  })
                  .join('')
            : '<li class="hint">No stack frame locations available.</li>';

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>TracePilot Details</title>
<style>
  body {
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 13px;
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    padding: 18px 22px;
    line-height: 1.5;
  }
  h1 {
    font-size: 18px;
    margin: 0 0 6px 0;
  }
  h2 {
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--vscode-descriptionForeground);
    margin: 18px 0 6px 0;
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
    padding-bottom: 4px;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 11.5px;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 12px;
  }
  .pill {
    display: inline-block;
    padding: 1px 7px;
    border-radius: 3px;
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
    font-size: 10.5px;
  }
  .primary-pill {
    color: var(--vscode-textLink-foreground, #60a5fa);
  }
  .muted { opacity: 0.7; }
  .toolbar {
    display: flex;
    gap: 8px;
    margin: 12px 0 16px 0;
  }
  button {
    padding: 5px 12px;
    border-radius: 3px;
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
    color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    cursor: pointer;
    font-family: inherit;
    font-size: 12px;
  }
  button.primary {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #ffffff);
    border-color: transparent;
  }
  .link-btn {
    background: none;
    border: none;
    padding: 0;
    color: var(--vscode-textLink-foreground, #60a5fa);
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
    text-decoration: underline;
  }
  pre {
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.12));
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
    border-radius: 4px;
    padding: 12px;
    overflow-x: auto;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .note {
    background: rgba(128,128,128,0.1);
    border-left: 3px solid var(--vscode-editorWarning-foreground, #eab308);
    padding: 8px 12px;
    margin-top: 8px;
    border-radius: 2px;
  }
  .hint { color: var(--vscode-descriptionForeground); font-size: 11.5px; }
  ul.frames { list-style: none; padding: 0; margin: 4px 0; }
  li.frame { padding: 3px 0; }
</style>
</head>
<body>
  <h1>TracePilot — ${escapeHtml(errorItem.errorType)}</h1>
  <div class="meta">
    <span class="pill">${escapeHtml(errorItem.language)}</span>
    <span class="pill">${escapeHtml(errorItem.category)}</span>
    <span class="pill">${escapeHtml(errorItem.severity)}</span>
    <span class="pill">source: ${escapeHtml(errorItem.source)}</span>
    ${errorItem.diagnosticSource ? `<span class="pill">provider: ${escapeHtml(errorItem.diagnosticSource)}</span>` : ''}
    ${errorItem.repeatCount > 1 ? `<span class="pill">seen &times;${errorItem.repeatCount}</span>` : ''}
  </div>

  ${httpBanner}
  <div><strong>Location:</strong> <code>${escapeHtml(primaryLocation)}</code></div>
  ${responseHandlerNote}
  ${rootCauseNote}

  <div class="toolbar">
    ${errorItem.filePath ? '<button class="primary" id="btn-go">Go to Error</button>' : ''}
    <button id="btn-copy">Copy Error Context for AI</button>
  </div>

  <h2>Simple Explanation</h2>
  <p>${escapeHtml(errorItem.explanation || errorItem.message)}</p>

  ${errorItem.possibleCause ? `<h2>Possible Cause</h2><p>${escapeHtml(errorItem.possibleCause)}</p>` : ''}
  ${errorItem.suggestion ? `<h2>Suggested Fix</h2><p>${escapeHtml(errorItem.suggestion)}</p>` : ''}

  <h2>Original Error Message</h2>
  <pre>${escapeHtml(errorItem.message)}</pre>

  <h2>Locations / Stack Frames</h2>
  <ul class="frames">${locationsHtml}</ul>

  <h2>Complete Raw Output</h2>
  <pre>${escapeHtml(errorItem.rawError || errorItem.message)}</pre>

  <div class="hint">Timestamp: ${escapeHtml(errorItem.timestamp)}</div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const goBtn = document.getElementById('btn-go');
  if (goBtn) goBtn.addEventListener('click', () => vscode.postMessage({ type: 'goPrimary' }));
  document.getElementById('btn-copy').addEventListener('click', () => vscode.postMessage({ type: 'copyContext' }));
  document.querySelectorAll('[data-frame]').forEach((btn) => {
    btn.addEventListener('click', () => vscode.postMessage({ type: 'goFrame', index: Number(btn.dataset.frame) }));
  });
</script>
</body>
</html>`;
    }

    dispose() {
        if (this.panel) {
            this.panel.dispose();
            this.panel = null;
        }
    }
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

module.exports = { ErrorDetailsView };
