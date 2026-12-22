'use strict';

const path = require('path');
const vscode = require('vscode');
const { ErrorStore } = require('./core/errorStore');
const { ErrorEngine } = require('./core/errorEngine');
const { DiagnosticDetector } = require('./detectors/diagnosticDetector');
const { TerminalDetector } = require('./detectors/terminalDetector');
const { ApiMonitorServer } = require('./detectors/apiMonitorServer');
const { HttpProxyServer } = require('./detectors/httpProxyServer');
const { HighlightService } = require('./services/highlightService');
const { NavigationService } = require('./services/navigationService');
const { copyErrorContext } = require('./services/aiIntegrationService');
const { ErrorPanelProvider } = require('./views/errorPanel');
const { ErrorDetailsView } = require('./views/errorDetails');

function getConfig() {
    return vscode.workspace.getConfiguration('tracepilot');
}

function getWorkspaceRoots() {
    return (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath);
}

function getWorkspaceLabel() {
    const folders = vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) {
        return 'No folder';
    }
    if (folders.length === 1) {
        return folders[0].name;
    }
    return `${folders[0].name} (+${folders.length - 1})`;
}

/**
 * Activate the TracePilot extension automatically when a workspace opens.
 * Wires System A (automatic workspace scanning), System B (backend API monitoring),
 * terminal runtime detection, shared ErrorEngine, ErrorStore, navigation, and UI views.
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
    const config = getConfig();

    const store = new ErrorStore({
        maxRuntimeErrors: config.get('maxRuntimeErrors', 100)
    });

    const errorEngine = new ErrorEngine({
        store,
        getWorkspaceRoots
    });

    const highlightService = new HighlightService({
        vscode,
        store,
        isEnabled: () => getConfig().get('enableEditorHighlighting', true)
    });

    const navigationService = new NavigationService({
        vscode,
        highlightService,
        getWorkspaceRoots,
        allowExternalNavigation: () => getConfig().get('allowExternalNavigation', false)
    });

    let panelProvider = null;
    const refreshPanel = () => {
        if (panelProvider) {
            panelProvider.update(store.getSnapshot());
        }
    };

    const notifyError = (errorItem) => {
        if (!getConfig().get('notifyOnRuntimeError', false)) {
            return;
        }
        const label =
            errorItem.category === 'api' && errorItem.statusCode
                ? `API ${errorItem.statusCode} ${errorItem.method || ''} ${errorItem.endpoint || ''}`
                : `${errorItem.errorType}: ${errorItem.message.slice(0, 90)}`;
        const buttons = errorItem.filePath ? ['Go to Error', 'View Details'] : ['View Details'];
        vscode.window.showErrorMessage(`TracePilot — ${label}`, ...buttons).then((choice) => {
            if (choice === 'Go to Error') {
                navigationService.navigateToError(errorItem);
            } else if (choice === 'View Details') {
                detailsView.show(errorItem);
            }
        });
    };

    // System A: Automatic workspace scanning & real-time IDE diagnostics.
    const diagnosticDetector = new DiagnosticDetector({
        vscode,
        errorEngine,
        store,
        isEnabled: () => getConfig().get('enableRealTimeDiagnostics', true),
        includeWarnings: () => getConfig().get('includeWarnings', true),
        getDebounceMs: () => getConfig().get('diagnosticDebounceMs', 250),
        isWarmupEnabled: () => getConfig().get('enableWorkspaceWarmup', true),
        getMaxWarmupFiles: () => getConfig().get('maxWarmupFiles', 50),
        onStatusChange: refreshPanel
    });

    // Runtime & terminal monitoring (with Run Application fallback).
    const terminalDetector = new TerminalDetector({
        vscode,
        errorEngine,
        isEnabled: () => getConfig().get('enableTerminalMonitoring', true),
        onStatusChange: refreshPanel,
        onNewRuntimeError: notifyError
    });

    // System B (Approach A): Localhost-only API error collector for framework adapters.
    const apiMonitorServer = new ApiMonitorServer({
        errorEngine,
        isEnabled: () => getConfig().get('enableApiMonitoring', true),
        getPort: () => getConfig().get('apiMonitorPort', 47832),
        getToken: () => getConfig().get('apiMonitorToken', ''),
        onNewApiError: notifyError,
        onStatusChange: refreshPanel
    });

    // System B (Approach B): Optional localhost HTTP monitoring proxy (off by default).
    const httpProxyServer = new HttpProxyServer({
        errorEngine,
        getTargetUrl: () => getConfig().get('proxyTargetUrl', ''),
        getPort: () => getConfig().get('proxyPort', 47833),
        getMaxCaptureBytes: () => getConfig().get('maxResponseCaptureBytes', 65536),
        onNewApiError: notifyError,
        onStatusChange: refreshPanel
    });

    const actions = {
        goToError: async (errorId) => {
            const errorItem = store.getErrorById(errorId);
            if (errorItem) {
                await navigationService.navigateToError(errorItem);
            }
        },
        goToLocation: async (location) => {
            await navigationService.navigateToError(location);
        },
        viewDetails: (errorId) => {
            const errorItem = store.getErrorById(errorId);
            if (errorItem) {
                detailsView.show(errorItem);
            }
        },
        copyContext: async (errorId) => {
            const errorItem = store.getErrorById(errorId);
            if (errorItem) {
                await copyErrorContext(vscode, errorItem);
            }
        },
        clearErrors: () => {
            store.clearRuntimeErrors(false);
        },
        runApplication: async () => {
            const command = await vscode.window.showInputBox({
                title: 'TracePilot: Run Application',
                prompt: 'Enter the command to start your application (e.g. npm run dev, node server.js, python main.py, cargo run)',
                placeHolder: 'npm run dev',
                ignoreFocusOut: true
            });
            if (!command || !command.trim()) {
                return;
            }
            await terminalDetector.runApplication(command.trim());
        },
        analyzePastedError: async () => {
            const text = await vscode.window.showInputBox({
                title: 'TracePilot: Analyze Error Text / Stack Trace',
                prompt: 'Paste an error message or stack trace line to explain and locate in your workspace',
                placeHolder: 'ReferenceError: user is not defined (at src/server.js:24:10)',
                ignoreFocusOut: true
            });
            if (!text || !text.trim()) {
                return;
            }
            const results = errorEngine.processRuntimeOutput(text, { source: 'manual' });
            if (results.length === 0) {
                vscode.window.showInformationMessage(
                    'TracePilot did not recognize an error pattern in the provided text.'
                );
                return;
            }
            detailsView.show(results[0].error);
        },
        showIntegrationGuide: async () => {
            const guidePath = path.join(context.extensionPath, 'integrations', 'README.md');
            try {
                const uri = vscode.Uri.file(guidePath);
                const doc = await vscode.workspace.openTextDocument(uri);
                await vscode.window.showTextDocument(doc, { preview: false });
            } catch (_error) {
                vscode.window.showInformationMessage(
                    'TracePilot: Add the Express, Python, PHP, or Java adapter from the integrations/ folder or enable TracePilot: Start HTTP Monitoring Proxy.'
                );
            }
        }
    };

    const detailsView = new ErrorDetailsView({
        vscode,
        getWorkspaceRoots,
        actions
    });

    panelProvider = new ErrorPanelProvider({
        vscode,
        store,
        getWorkspaceRoots,
        getWorkspaceLabel,
        getStatuses: () => ({
            workspace: diagnosticDetector.getStatus(),
            terminal: terminalDetector.getStatus(),
            apiMonitor: apiMonitorServer.getStatus(),
            httpProxy: httpProxyServer.getStatus()
        }),
        actions
    });

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('tracepilot.errorPanel', panelProvider)
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('tracepilot.openPanel', async () => {
            await vscode.commands.executeCommand('tracepilot.errorPanel.focus');
        }),
        vscode.commands.registerCommand('tracepilot.runApplication', actions.runApplication),
        vscode.commands.registerCommand('tracepilot.stopApplication', () => {
            terminalDetector.stopApplication();
            vscode.window.showInformationMessage('TracePilot: Stopped running application.');
        }),
        vscode.commands.registerCommand('tracepilot.clearErrors', actions.clearErrors),
        vscode.commands.registerCommand('tracepilot.goToError', actions.goToError),
        vscode.commands.registerCommand('tracepilot.viewErrorDetails', actions.viewDetails),
        vscode.commands.registerCommand('tracepilot.copyErrorContext', actions.copyContext),
        vscode.commands.registerCommand('tracepilot.analyzePastedError', actions.analyzePastedError),
        vscode.commands.registerCommand('tracepilot.showIntegrationGuide', actions.showIntegrationGuide),
        vscode.commands.registerCommand('tracepilot.toggleApiMonitor', async () => {
            const cfg = getConfig();
            const next = !cfg.get('enableApiMonitoring', true);
            await cfg.update('enableApiMonitoring', next, vscode.ConfigurationTarget.Global);
            if (next) {
                const status = await apiMonitorServer.start();
                vscode.window.showInformationMessage(
                    status.running
                        ? `TracePilot API Monitor listening on http://127.0.0.1:${status.port}`
                        : `TracePilot API Monitor could not start: ${status.error || 'unknown error'}`
                );
            } else {
                await apiMonitorServer.stop();
                vscode.window.showInformationMessage('TracePilot API Monitor stopped.');
            }
            refreshPanel();
        }),
        vscode.commands.registerCommand('tracepilot.startHttpProxy', async () => {
            const current = getConfig().get('proxyTargetUrl', '');
            const target = await vscode.window.showInputBox({
                title: 'TracePilot: Start HTTP Monitoring Proxy',
                prompt: 'Enter your local backend HTTP URL (plain http:// only, no TLS interception)',
                value: current || 'http://127.0.0.1:3000',
                placeHolder: 'http://127.0.0.1:3000',
                ignoreFocusOut: true
            });
            if (!target || !target.trim()) {
                return;
            }
            const status = await httpProxyServer.start(target.trim());
            vscode.window.showInformationMessage(
                status.running
                    ? `TracePilot HTTP Proxy listening on http://127.0.0.1:${status.port} → ${status.targetUrl}`
                    : `TracePilot HTTP Proxy failed: ${status.error || 'unknown error'}`
            );
            refreshPanel();
        }),
        vscode.commands.registerCommand('tracepilot.stopHttpProxy', async () => {
            await httpProxyServer.stop();
            vscode.window.showInformationMessage('TracePilot HTTP Proxy stopped.');
            refreshPanel();
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (!event.affectsConfiguration('tracepilot')) {
                return;
            }
            const updated = getConfig();
            store.setMaxRuntimeErrors(updated.get('maxRuntimeErrors', 100));
            diagnosticDetector.scanAll();
            highlightService.refreshVisibleEditors();

            if (event.affectsConfiguration('tracepilot.enableApiMonitoring') ||
                event.affectsConfiguration('tracepilot.apiMonitorPort') ||
                event.affectsConfiguration('tracepilot.apiMonitorToken')) {
                apiMonitorServer.start().catch(() => {});
            }

            if (event.affectsConfiguration('tracepilot.enableHttpProxy') ||
                event.affectsConfiguration('tracepilot.proxyPort') ||
                event.affectsConfiguration('tracepilot.proxyTargetUrl')) {
                if (updated.get('enableHttpProxy', false)) {
                    httpProxyServer.start().catch(() => {});
                } else {
                    httpProxyServer.stop().catch(() => {});
                }
            }

            refreshPanel();
        })
    );

    context.subscriptions.push(
        diagnosticDetector,
        terminalDetector,
        apiMonitorServer,
        httpProxyServer,
        highlightService,
        panelProvider,
        detailsView
    );

    // Start detectors automatically (never executes project code or starts user backends).
    diagnosticDetector.start();
    terminalDetector.start();
    apiMonitorServer.start().catch(() => {});
    if (config.get('enableHttpProxy', false) && config.get('proxyTargetUrl', '')) {
        httpProxyServer.start().catch(() => {});
    }
}

function deactivate() {
    // All listeners, timers, servers, sockets, and processes clean up via context.subscriptions.
}

module.exports = {
    activate,
    deactivate
};
