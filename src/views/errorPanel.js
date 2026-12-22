'use strict';

const crypto = require('crypto');
const { getFileName, toDisplayPath } = require('../utils/pathUtils');

/**
 * Activity Bar WebviewView provider for TracePilot's unified error panel.
 * Displays Code Diagnostics, Runtime Errors, HTTP API Errors, and Warnings
 * using pure HTML, CSS, and vanilla JavaScript matched to Light/Dark IDE themes.
 */
class ErrorPanelProvider {
    /**
     * @param {object} options
     * @param {typeof import('vscode')} options.vscode
     * @param {import('../core/errorStore').ErrorStore} options.store
     * @param {() => string[]} options.getWorkspaceRoots
     * @param {() => string} [options.getWorkspaceLabel]
     * @param {() => object} options.getStatuses
     * @param {object} options.actions
     */
    constructor({ vscode, store, getWorkspaceRoots, getWorkspaceLabel, getStatuses, actions }) {
        this.vscode = vscode;
        this.store = store;
        this.getWorkspaceRoots = getWorkspaceRoots;
        this.getWorkspaceLabel =
            typeof getWorkspaceLabel === 'function' ? getWorkspaceLabel : () => 'No workspace';
        this.getStatuses = typeof getStatuses === 'function' ? getStatuses : () => ({});
        this.actions = actions;
        this.view = null;
        this.activeFilter = 'all';

        this.storeSubscription = this.store.onDidChange((snapshot) => {
            this.update(snapshot);
        });
    }

    /**
     * Called by VS Code / Antigravity when the user opens the TracePilot Activity Bar view.
     * @param {import('vscode').WebviewView} webviewView
     */
    resolveWebviewView(webviewView) {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: []
        };

        webviewView.webview.html = this._buildShellHtml();

        webviewView.webview.onDidReceiveMessage(async (message) => {
            if (!message || !message.type) {
                return;
            }
            if (message.type === 'ready') {
                this.update(this.store.getSnapshot());
                return;
            }
            if (message.type === 'setFilter') {
                this.activeFilter = ['all', 'diagnostic', 'runtime', 'api'].includes(message.filter)
                    ? message.filter
                    : 'all';
                this.update(this.store.getSnapshot());
                return;
            }
            if (message.type === 'goToError' && message.id) {
                await this.actions.goToError(message.id);
                return;
            }
            if (message.type === 'viewDetails' && message.id) {
                this.actions.viewDetails(message.id);
                return;
            }
            if (message.type === 'copyContext' && message.id) {
                await this.actions.copyContext(message.id);
                return;
            }
            if (message.type === 'dismissError' && message.id) {
                this.store.removeRuntimeError(message.id);
                return;
            }
            if (message.type === 'clearErrors') {
                this.actions.clearErrors();
                return;
            }
            if (message.type === 'runApp') {
                await this.actions.runApplication();
                return;
            }
            if (message.type === 'analyzeText') {
                await this.actions.analyzePastedError();
                return;
            }
            if (message.type === 'showGuide') {
                await this.actions.showIntegrationGuide();
            }
        });

        webviewView.onDidDispose(() => {
            this.view = null;
        });

        this.update(this.store.getSnapshot());
    }

    /**
     * Push the latest error snapshot and subsystem statuses to the Webview UI.
     * @param {object} snapshot
     */
    update(snapshot) {
        if (!this.view) {
            return;
        }

        const totalBadge = snapshot.totalErrors + snapshot.totalWarnings;
        this.view.badge =
            totalBadge > 0
                ? {
                      value: totalBadge,
                      tooltip: `${snapshot.totalErrors} error(s), ${snapshot.totalWarnings} warning(s)`
                  }
                : undefined;

        const workspaceRoots = this.getWorkspaceRoots();
        const statuses = this.getStatuses();

        const serialized = snapshot.all.map((item) => ({
            id: item.id,
            language: item.language,
            category: item.category,
            severity: item.severity,
            errorType: item.errorType,
            message: item.message,
            explanation: item.explanation || item.message,
            suggestion: item.suggestion || '',
            fileName: item.filePath ? getFileName(item.filePath) : 'Unknown file',
            displayPath: toDisplayPath(item.filePath, workspaceRoots),
            hasLocation: Boolean(item.filePath),
            line: item.line,
            column: item.column,
            source: item.source,
            repeatCount: item.repeatCount || 1,
            inWorkspace: item.inWorkspace,
            framework: item.framework || null,
            method: item.method || null,
            endpoint: item.endpoint || null,
            statusCode: item.statusCode ?? null,
            expectedFailure: Boolean(item.expectedFailure)
        }));

        this.view.webview.postMessage({
            type: 'state',
            payload: {
                workspaceLabel: this.getWorkspaceLabel(),
                activeFilter: this.activeFilter,
                codeErrorCount: snapshot.codeErrorCount,
                runtimeErrorCount: snapshot.runtimeErrorCount,
                apiErrorCount: snapshot.apiErrorCount,
                totalWarnings: snapshot.totalWarnings,
                statuses,
                items: serialized
            }
        });
    }

    _buildShellHtml() {
        const nonce = crypto.randomBytes(16).toString('hex');
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>TracePilot</title>
<style>
  :root {
    --tp-error: var(--vscode-errorForeground, #f87171);
    --tp-warning: var(--vscode-editorWarning-foreground, #eab308);
    --tp-api: var(--vscode-charts-orange, #f59e0b);
    --tp-ok: var(--vscode-charts-green, #4ade80);
    --tp-border: var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
    --tp-muted: var(--vscode-descriptionForeground, #8b949e);
    --tp-card: var(--vscode-sideBarSectionHeader-background, rgba(128, 128, 128, 0.08));
    --tp-hover: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.14));
    --tp-btn-bg: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.2));
    --tp-btn-fg: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    --tp-btn-primary-bg: var(--vscode-button-background, #0e639c);
    --tp-btn-primary-fg: var(--vscode-button-foreground, #ffffff);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 10px;
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: var(--vscode-font-size, 12px);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
  }
  .header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    margin-bottom: 8px;
  }
  .brand {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
  }
  .ws-name {
    font-size: 10.5px;
    color: var(--tp-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .toolbar {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  button {
    border: 1px solid var(--tp-border);
    background: var(--tp-btn-bg);
    color: var(--tp-btn-fg);
    border-radius: 3px;
    padding: 3px 8px;
    font-size: 11px;
    cursor: pointer;
    font-family: inherit;
  }
  button:hover { background: var(--tp-hover); }
  button.primary {
    background: var(--tp-btn-primary-bg);
    color: var(--tp-btn-primary-fg);
    border-color: transparent;
  }
  button.primary:hover { opacity: 0.92; }
  .stats {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
    margin-bottom: 10px;
  }
  .stat-box {
    border: 1px solid var(--tp-border);
    border-radius: 4px;
    padding: 6px 8px;
    background: var(--tp-card);
  }
  .stat-label {
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--tp-muted);
  }
  .stat-value {
    font-size: 16px;
    font-weight: 700;
    margin-top: 1px;
  }
  .stat-value.err { color: var(--tp-error); }
  .stat-value.api { color: var(--tp-api); }
  .stat-value.warn { color: var(--tp-warning); }
  .tabs {
    display: flex;
    gap: 3px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--tp-border);
    padding-bottom: 6px;
  }
  .tab {
    flex: 1;
    text-align: center;
    padding: 4px 4px;
    border-radius: 3px;
    font-size: 10.5px;
    background: transparent;
    border: 1px solid transparent;
    color: var(--tp-muted);
  }
  .tab.active {
    background: var(--tp-card);
    border-color: var(--tp-border);
    color: var(--vscode-foreground);
    font-weight: 600;
  }
  .status {
    font-size: 10px;
    color: var(--tp-muted);
    padding: 5px 7px;
    border-radius: 3px;
    border: 1px dashed var(--tp-border);
    margin-bottom: 10px;
    line-height: 1.45;
  }
  .status-line {
    display: flex;
    justify-content: space-between;
    gap: 6px;
  }
  .card {
    border: 1px solid var(--tp-border);
    border-left: 3px solid var(--tp-error);
    border-radius: 4px;
    padding: 8px;
    margin-bottom: 8px;
    background: var(--tp-card);
  }
  .card.warning { border-left-color: var(--tp-warning); }
  .card.api { border-left-color: var(--tp-api); }
  .card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
  }
  .badge {
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    padding: 1px 5px;
    border-radius: 2px;
    border: 1px solid var(--tp-border);
  }
  .badge.error { color: var(--tp-error); }
  .badge.warning { color: var(--tp-warning); }
  .badge.api { color: var(--tp-api); }
  .meta-right {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    color: var(--tp-muted);
  }
  .location {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    margin: 4px 0;
    word-break: break-all;
  }
  .location a {
    color: var(--vscode-textLink-foreground, #60a5fa);
    text-decoration: none;
    cursor: pointer;
  }
  .location a:hover { text-decoration: underline; }
  .endpoint {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    font-weight: 600;
    margin: 3px 0;
    word-break: break-all;
  }
  .explanation {
    margin: 5px 0;
    line-height: 1.4;
    word-break: break-word;
  }
  .suggestion {
    font-size: 11px;
    color: var(--tp-muted);
    margin: 4px 0 7px 0;
    padding-left: 7px;
    border-left: 2px solid var(--tp-border);
    line-height: 1.35;
  }
  .actions {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }
  .empty {
    text-align: center;
    color: var(--tp-muted);
    padding: 16px 8px;
    line-height: 1.5;
  }
  .empty strong {
    display: block;
    color: var(--vscode-foreground);
    margin-bottom: 4px;
  }
  .muted-note {
    font-size: 10px;
    color: var(--tp-muted);
    margin-top: 2px;
  }
</style>
</head>
<body>
  <div class="header">
    <span class="brand">TRACEPILOT</span>
    <span class="ws-name" id="workspace-label"></span>
  </div>

  <div class="toolbar">
    <button class="primary" id="btn-run" title="Run an app command with TracePilot monitoring">Run App</button>
    <button id="btn-analyze" title="Paste an error or stack trace to explain and navigate">Analyze</button>
    <button id="btn-guide" title="Open backend API integration guide">API Setup</button>
    <button id="btn-clear" title="Clear runtime and API errors">Clear</button>
  </div>

  <div class="stats">
    <div class="stat-box">
      <div class="stat-label">Code Errors</div>
      <div class="stat-value err" id="stat-code">0</div>
    </div>
    <div class="stat-box">
      <div class="stat-label">Runtime Errors</div>
      <div class="stat-value err" id="stat-runtime">0</div>
    </div>
    <div class="stat-box">
      <div class="stat-label">API Errors</div>
      <div class="stat-value api" id="stat-api">0</div>
    </div>
    <div class="stat-box">
      <div class="stat-label">Warnings</div>
      <div class="stat-value warn" id="stat-warnings">0</div>
    </div>
  </div>

  <div class="tabs">
    <button class="tab active" data-filter="all">All</button>
    <button class="tab" data-filter="diagnostic">Code</button>
    <button class="tab" data-filter="runtime">Runtime</button>
    <button class="tab" data-filter="api">API</button>
  </div>

  <div class="status" id="status-box">Initializing TracePilot monitors...</div>
  <div id="list"></div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isApiItem(item) {
    return item.category === 'api' || item.source === 'http-monitor' || item.source === 'http-proxy';
  }

  function categoryHeading(item) {
    if (isApiItem(item)) {
      if (item.statusCode) {
        return 'API ERROR — ' + item.statusCode + (item.errorType ? ' ' + item.errorType : '');
      }
      return 'API ERROR';
    }
    if (item.category === 'syntax') return 'SYNTAX ERROR';
    if (item.category === 'type') return 'TYPE ERROR';
    if (item.category === 'compile') return item.severity === 'warning' ? 'COMPILER WARNING' : 'COMPILER ERROR';
    if (item.category === 'database') return 'DATABASE ERROR';
    if (item.category === 'network') return 'NETWORK ERROR';
    if (item.category === 'config') return 'CONFIG / MODULE ERROR';
    if (item.source === 'diagnostic') return item.severity === 'warning' ? 'CODE WARNING' : 'CODE ERROR';
    return item.severity === 'warning' ? 'RUNTIME WARNING' : 'RUNTIME ERROR';
  }

  document.getElementById('btn-run').addEventListener('click', () => vscode.postMessage({ type: 'runApp' }));
  document.getElementById('btn-analyze').addEventListener('click', () => vscode.postMessage({ type: 'analyzeText' }));
  document.getElementById('btn-guide').addEventListener('click', () => vscode.postMessage({ type: 'showGuide' }));
  document.getElementById('btn-clear').addEventListener('click', () => vscode.postMessage({ type: 'clearErrors' }));

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      vscode.postMessage({ type: 'setFilter', filter: btn.dataset.filter });
    });
  });

  document.getElementById('list').addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const id = target.dataset.id;
    if (action === 'go') vscode.postMessage({ type: 'goToError', id });
    if (action === 'details') vscode.postMessage({ type: 'viewDetails', id });
    if (action === 'copy') vscode.postMessage({ type: 'copyContext', id });
    if (action === 'dismiss') vscode.postMessage({ type: 'dismissError', id });
  });

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.type !== 'state') return;
    const state = message.payload;

    document.getElementById('workspace-label').textContent = state.workspaceLabel || '';
    document.getElementById('stat-code').textContent = state.codeErrorCount || 0;
    document.getElementById('stat-runtime').textContent = state.runtimeErrorCount || 0;
    document.getElementById('stat-api').textContent = state.apiErrorCount || 0;
    document.getElementById('stat-warnings').textContent = state.totalWarnings || 0;

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === state.activeFilter);
    });

    const st = state.statuses || {};
    const ws = st.workspace || {};
    const tm = st.terminal || {};
    const api = st.apiMonitor || {};
    const px = st.httpProxy || {};

    const wsText = ws.state === 'scanning'
      ? 'Scanning files...'
      : ws.state === 'disabled'
        ? 'Disabled'
        : ws.truncated
          ? 'Ready (' + (ws.warmedFiles || 0) + ' warmed, capped)'
          : 'Ready (' + (ws.warmedFiles || 0) + ' warmed)';

    const tmText = tm.isRunningCommand
      ? 'Running: ' + tm.activeCommand
      : tm.shellIntegrationSupported
        ? 'Shell integration active'
        : 'Use Run App fallback';

    const apiText = api.running
      ? '127.0.0.1:' + api.port
      : api.error
        ? 'Error: ' + api.error
        : 'Off';

    const pxText = px.running
      ? '127.0.0.1:' + px.port + ' → ' + px.targetUrl
      : 'Off';

    document.getElementById('status-box').innerHTML =
      '<div class="status-line"><span>Workspace</span><span>' + esc(wsText) + '</span></div>' +
      '<div class="status-line"><span>Terminal</span><span>' + esc(tmText) + '</span></div>' +
      '<div class="status-line"><span>API Monitor</span><span>' + esc(apiText) + '</span></div>' +
      '<div class="status-line"><span>HTTP Proxy</span><span>' + esc(pxText) + '</span></div>';

    const filtered = (state.items || []).filter((item) => {
      if (state.activeFilter === 'diagnostic') return item.source === 'diagnostic';
      if (state.activeFilter === 'api') return isApiItem(item);
      if (state.activeFilter === 'runtime') return item.source !== 'diagnostic' && !isApiItem(item);
      return true;
    });

    const listEl = document.getElementById('list');
    if (filtered.length === 0) {
      listEl.innerHTML = \`
        <div class="empty">
          <strong>No active errors in this view</strong>
          Code diagnostics update automatically as you open, create, edit, and save files. Backend API errors appear when sent via a TracePilot adapter or the optional HTTP proxy.
        </div>
      \`;
      return;
    }

    listEl.innerHTML = filtered.map((item) => {
      const apiCard = isApiItem(item);
      const cardClass = apiCard ? 'api' : item.severity;
      const badgeClass = apiCard ? 'api' : item.severity;
      const repeatBadge = item.repeatCount > 1 ? '<span class="badge">&times;' + item.repeatCount + '</span>' : '';
      const kindTag = apiCard
        ? (item.framework || item.language)
        : item.language;
      const expectedTag = apiCard && item.expectedFailure ? '<span class="badge">4xx</span>' : '';

      const locParts = [esc(item.fileName)];
      if (item.line) locParts.push('Line ' + item.line);
      if (item.column) locParts.push('Col ' + item.column);
      const locText = locParts.join(' — ');

      const endpointHtml = apiCard && item.endpoint
        ? '<div class="endpoint">' + esc((item.method || 'HTTP') + ' ' + item.endpoint) + '</div>'
        : '';

      const locHtml = item.hasLocation
        ? '<div class="location"><a data-action="go" data-id="' + esc(item.id) + '" title="' + esc(item.displayPath) + '">' + locText + '</a></div>'
        : '<div class="muted-note">No source location metadata</div>';

      const goBtn = item.hasLocation
        ? '<button class="primary" data-action="go" data-id="' + esc(item.id) + '">Go to Error</button>'
        : '';
      const dismissBtn = item.source !== 'diagnostic'
        ? '<button data-action="dismiss" data-id="' + esc(item.id) + '">Dismiss</button>'
        : '';
      const suggestionHtml = item.suggestion
        ? '<div class="suggestion"><strong>Possible Fix:</strong> ' + esc(item.suggestion) + '</div>'
        : '';

      const bodyText = apiCard
        ? '<strong>' + esc(item.message) + '</strong><div class="muted-note" style="margin-top:3px;"><strong>Why:</strong> ' + esc(item.explanation) + '</div>'
        : esc(item.explanation);

      return \`
        <div class="card \${esc(cardClass)}">
          <div class="card-top">
            <span class="badge \${esc(badgeClass)}">\${esc(categoryHeading(item))}</span>
            <span class="meta-right">
              \${expectedTag}
              <span>\${esc(kindTag)}</span>
              \${repeatBadge}
            </span>
          </div>
          \${endpointHtml}
          \${locHtml}
          <div class="explanation">\${bodyText}</div>
          \${suggestionHtml}
          <div class="actions">
            \${goBtn}
            <button data-action="details" data-id="\${esc(item.id)}">View Details</button>
            <button data-action="copy" data-id="\${esc(item.id)}">Copy Error Context</button>
            \${dismissBtn}
          </div>
        </div>
      \`;
    }).join('');
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
    }

    dispose() {
        if (this.storeSubscription) {
            this.storeSubscription.dispose();
            this.storeSubscription = null;
        }
    }
}

module.exports = { ErrorPanelProvider };
