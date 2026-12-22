'use strict';

const { spawn } = require('child_process');
const { BoundedTextBuffer, stripAnsi, inferLanguageFromCommand } = require('../utils/terminalUtils');

const FLUSH_IDLE_MS = 450;

/**
 * Monitors backend/runtime errors from two sources:
 *   1. Automatic Terminal Shell Integration (when supported by the host IDE).
 *   2. Controlled Execution fallback (`TracePilot: Run Application`), which spawns
 *      any normal command (npm run dev, node server.js, python main.py, cargo run, etc.)
 *      and streams both stdout and stderr into a live TracePilot terminal tab.
 *
 * Neither mode modifies the user's source code or suppresses application output.
 */
class TerminalDetector {
    /**
     * @param {object} options
     * @param {typeof import('vscode')} options.vscode
     * @param {import('../core/errorEngine').ErrorEngine} options.errorEngine
     * @param {() => boolean} [options.isEnabled]
     * @param {(errorItem: object) => void} [options.onNewRuntimeError]
     * @param {() => string} [options.getDefaultCwd]
     */
    constructor({ vscode, errorEngine, isEnabled, onNewRuntimeError, onStatusChange, getDefaultCwd }) {
        this.vscode = vscode;
        this.errorEngine = errorEngine;
        this.isEnabled = typeof isEnabled === 'function' ? isEnabled : () => true;
        this.onNewRuntimeError =
            typeof onNewRuntimeError === 'function' ? onNewRuntimeError : () => {};
        this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};
        this.getDefaultCwd =
            typeof getDefaultCwd === 'function'
                ? getDefaultCwd
                : () => {
                      const folders = vscode.workspace.workspaceFolders || [];
                      return folders.length > 0 ? folders[0].uri.fsPath : process.cwd();
                  };

        this.shellIntegrationSupported =
            typeof vscode.window.onDidStartTerminalShellExecution === 'function' &&
            typeof vscode.window.onDidEndTerminalShellExecution === 'function';

        this.disposables = [];
        this.activeProcess = null;
        this.activeTerminal = null;
        this.activeRunCommand = null;
        this.started = false;
    }

    /**
     * Start automatic terminal monitoring if the host IDE exposes shell integration events.
     */
    start() {
        if (this.started) {
            return;
        }
        this.started = true;

        if (!this.shellIntegrationSupported) {
            return;
        }

        this.disposables.push(
            this.vscode.window.onDidStartTerminalShellExecution((event) => {
                if (!this.isEnabled()) {
                    return;
                }
                this._monitorExecution(event.execution).catch(() => {
                    // Never crash the extension if a terminal closes mid-stream.
                });
            })
        );
    }

    /**
     * Return a human-readable summary of terminal monitoring capabilities.
     * @returns {{ shellIntegrationSupported: boolean, isRunningCommand: boolean, activeCommand: string|null }}
     */
    getStatus() {
        return {
            shellIntegrationSupported: this.shellIntegrationSupported,
            isRunningCommand: Boolean(this.activeProcess),
            activeCommand: this.activeRunCommand
        };
    }

    /**
     * Stream and buffer output from a VS Code TerminalShellExecution.
     * Uses an idle flush timer so errors from long-running servers are detected promptly.
     * @param {import('vscode').TerminalShellExecution} execution
     */
    async _monitorExecution(execution) {
        if (!execution || typeof execution.read !== 'function') {
            return;
        }

        const commandLine =
            execution.commandLine && typeof execution.commandLine.value === 'string'
                ? execution.commandLine.value
                : '';
        const languageHint = inferLanguageFromCommand(commandLine);
        const buffer = new BoundedTextBuffer(64000);
        let idleTimer = null;

        const flushBuffer = () => {
            if (idleTimer) {
                clearTimeout(idleTimer);
                idleTimer = null;
            }
            if (buffer.isEmpty) {
                return;
            }
            const chunk = buffer.flush();
            this._processChunk(chunk, languageHint, 'terminal');
        };

        try {
            const stream = execution.read();
            for await (const rawData of stream) {
                if (!this.isEnabled()) {
                    continue;
                }
                const clean = stripAnsi(String(rawData));
                if (!clean) {
                    continue;
                }
                buffer.append(clean);

                if (idleTimer) {
                    clearTimeout(idleTimer);
                }
                idleTimer = setTimeout(flushBuffer, FLUSH_IDLE_MS);
            }
        } finally {
            flushBuffer();
        }
    }

    /**
     * Fallback runner command: `TracePilot: Run Application`.
     * Spawns the command inside a dedicated terminal tab (Pseudoterminal) and monitors
     * both stdout and stderr in full, regardless of shell integration availability.
     * @param {string} commandLine
     * @param {string} [cwd]
     */
    async runApplication(commandLine, cwd) {
        const trimmed = String(commandLine || '').trim();
        if (!trimmed) {
            return;
        }

        // Stop any previous TracePilot-managed process cleanly before starting a new one.
        this.stopApplication();

        const workingDir = cwd || this.getDefaultCwd();
        const languageHint = inferLanguageFromCommand(trimmed);
        const stdoutBuffer = new BoundedTextBuffer(64000);
        const stderrBuffer = new BoundedTextBuffer(64000);
        let stdoutTimer = null;
        let stderrTimer = null;

        const flushStdout = () => {
            if (stdoutTimer) {
                clearTimeout(stdoutTimer);
                stdoutTimer = null;
            }
            if (!stdoutBuffer.isEmpty) {
                this._processChunk(stdoutBuffer.flush(), languageHint, 'runner');
            }
        };

        const flushStderr = () => {
            if (stderrTimer) {
                clearTimeout(stderrTimer);
                stderrTimer = null;
            }
            if (!stderrBuffer.isEmpty) {
                this._processChunk(stderrBuffer.flush(), languageHint, 'runner');
            }
        };

        const writeEmitter = new this.vscode.EventEmitter();
        const closeEmitter = new this.vscode.EventEmitter();
        const writeTerminal = (text) => {
            writeEmitter.fire(String(text).replace(/\r?\n/g, '\r\n'));
        };

        const pty = {
            onDidWrite: writeEmitter.event,
            onDidClose: closeEmitter.event,
            open: () => {
                writeTerminal(`TracePilot Runner — CWD: ${workingDir}\n`);
                writeTerminal(`> ${trimmed}\n\n`);

                const child = spawn(trimmed, [], {
                    cwd: workingDir,
                    shell: true,
                    env: process.env
                });

                this.activeProcess = child;
                this.activeRunCommand = trimmed;
                this.onStatusChange(this.getStatus());

                child.stdout.on('data', (chunk) => {
                    const text = chunk.toString('utf8');
                    writeTerminal(text);
                    stdoutBuffer.append(stripAnsi(text));
                    if (stdoutTimer) clearTimeout(stdoutTimer);
                    stdoutTimer = setTimeout(flushStdout, FLUSH_IDLE_MS);
                });

                child.stderr.on('data', (chunk) => {
                    const text = chunk.toString('utf8');
                    writeTerminal(text);
                    stderrBuffer.append(stripAnsi(text));
                    if (stderrTimer) clearTimeout(stderrTimer);
                    stderrTimer = setTimeout(flushStderr, FLUSH_IDLE_MS);
                });

                child.on('error', (err) => {
                    writeTerminal(`\n[TracePilot] Failed to start command: ${err.message}\n`);
                    this._processChunk(`Error: ${err.message}`, languageHint, 'runner');
                });

                child.on('close', (code) => {
                    flushStdout();
                    flushStderr();
                    writeTerminal(`\n[TracePilot] Process exited with code ${code ?? 0}.\n`);
                    this.activeProcess = null;
                    this.activeRunCommand = null;
                    this.onStatusChange(this.getStatus());
                });
            },
            handleInput: (data) => {
                // Allow Ctrl+C inside the TracePilot terminal tab to stop the running app.
                if (data === '\u0003') {
                    writeTerminal('^C\n');
                    this.stopApplication();
                    return;
                }
                if (this.activeProcess && this.activeProcess.stdin && !this.activeProcess.stdin.destroyed) {
                    this.activeProcess.stdin.write(data);
                }
            },
            close: () => {
                flushStdout();
                flushStderr();
                this.stopApplication();
                writeEmitter.dispose();
                closeEmitter.dispose();
            }
        };

        this.activeTerminal = this.vscode.window.createTerminal({
            name: 'TracePilot Run',
            pty
        });
        this.activeTerminal.show(true);
    }

    /**
     * Stop any currently running process started via `TracePilot: Run Application`.
     */
    stopApplication() {
        const proc = this.activeProcess;
        this.activeProcess = null;
        this.activeRunCommand = null;
        this.onStatusChange(this.getStatus());
        if (!proc || proc.killed) {
            return;
        }
        try {
            if (process.platform === 'win32' && proc.pid) {
                // Kill the full process tree on Windows so child servers release ports cleanly.
                spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
                    stdio: 'ignore',
                    windowsHide: true
                });
            } else {
                proc.kill('SIGTERM');
            }
        } catch (_error) {
            // Best-effort cleanup.
        }
    }

    _processChunk(text, languageHint, source) {
        const results = this.errorEngine.processRuntimeOutput(text, {
            languageHint,
            source,
            record: true
        });
        for (const result of results) {
            if (!result.isDuplicate) {
                this.onNewRuntimeError(result.error);
            }
        }
    }

    dispose() {
        this.stopApplication();
        if (this.activeTerminal) {
            try {
                this.activeTerminal.dispose();
            } catch (_error) {
                // Ignore if already closed.
            }
            this.activeTerminal = null;
        }
        for (const item of this.disposables) {
            if (item && typeof item.dispose === 'function') {
                item.dispose();
            }
        }
        this.disposables = [];
        this.started = false;
    }
}

module.exports = { TerminalDetector };
