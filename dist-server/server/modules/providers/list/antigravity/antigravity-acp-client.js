/**
 * Antigravity ACP Client
 *
 * Thin JSON-RPC peer over `agy acp`'s newline-delimited stdio transport.
 * Knows the framing and the request/response bookkeeping; knows nothing about
 * Antigravity's business semantics — the runtime subscribes to notifications
 * and registers handlers for the server->client requests it can answer
 * (`session/request_permission` and, if a future engine starts sending it,
 * elicitation).
 *
 * Unknown server->client requests are answered with an empty result rather
 * than an error: the engine keeps running (verified against agy 1.5.14),
 * while an error reply could abort the engine's turn.
 *
 * @module antigravity-acp-client
 */
import crossSpawn from 'cross-spawn';
import { readObjectRecord } from '../../../../shared/utils.js';
/** Error rejected into pending requests when the engine process dies. */
export class AcpConnectionClosedError extends Error {
    code;
    constructor(message, code) {
        super(message);
        this.name = 'AcpConnectionClosedError';
        this.code = code;
    }
}
/**
 * A live `agy acp` connection. One instance per engine process; the runtime
 * and session manager keep one per resident antigravity session.
 */
export class AntigravityAcpClient {
    child;
    onDiagnostic;
    nextId = 1;
    pending = new Map();
    requestHandlers = new Map();
    notificationSubscribers = new Set();
    exit;
    resolveExit;
    killTimer;
    buffer = '';
    closed = false;
    exitInfo = null;
    constructor(options) {
        this.onDiagnostic = options.onDiagnostic;
        this.exit = new Promise((resolve) => { this.resolveExit = resolve; });
        this.child = crossSpawn(options.enginePath, options.args, {
            cwd: options.cwd,
            // A provided environment replaces wholesale, exactly like the print
            // path's crossSpawn call: callers pass buildAntigravitySubprocessEnv()
            // to strip the residual SSH variables that flip agy's token store, and
            // merging over process.env would quietly bring them back.
            env: options.env ?? process.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        // A write racing the engine's death surfaces as an EPIPE error event on
        // stdin; unhandled, it would crash the whole server. Like the print
        // path's stdin handling, the exit itself already settles the run.
        this.child.stdin.on('error', (error) => {
            if (error.code === 'EPIPE')
                return;
            this.onDiagnostic?.(`[agy acp] stdin error: ${error.message}`);
        });
        this.child.stdout.setEncoding('utf8');
        this.child.stdout.on('data', (chunk) => this.ingest(chunk));
        this.child.stderr.setEncoding('utf8');
        this.child.stderr.on('data', (chunk) => {
            for (const line of chunk.split('\n')) {
                const trimmed = line.trim();
                if (trimmed)
                    this.onDiagnostic?.(`[agy acp stderr] ${trimmed}`);
            }
        });
        this.child.on('error', (error) => {
            // A spawn error means there is no child. A failed kill is not proof
            // of exit and must not authorize a replacement process.
            if (this.child.pid === undefined)
                this.handleExit(null, null, error);
            else
                this.onDiagnostic?.(`[agy acp] process error: ${error.message}`);
        });
        this.child.on('exit', (code, signal) => {
            this.handleExit(code, signal);
        });
    }
    /**
     * Resolves when the engine process exits (any reason). The runtime uses
     * this to fail the in-flight run; step 2 also uses it for crash handling.
     */
    whenExit() {
        return this.exit;
    }
    /** Registers the handler for one server->client request method. */
    handleServerRequest(method, handler) {
        this.requestHandlers.set(method, handler);
    }
    /** Subscribes to engine notifications (`session/update` and friends). */
    onNotification(subscriber) {
        this.notificationSubscribers.add(subscriber);
        return () => this.notificationSubscribers.delete(subscriber);
    }
    /** Sends a client->server request and resolves with the result frame. */
    request(method, params, timeoutMs = method === 'session/prompt' ? undefined : 30_000) {
        if (this.closed || !this.child.stdin || this.exitInfo) {
            return Promise.reject(new AcpConnectionClosedError(`agy acp is not running (method: ${method})`, -32000));
        }
        const id = this.nextId++;
        const frame = { jsonrpc: '2.0', id, method, params };
        return new Promise((resolve, reject) => {
            const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
                this.pending.delete(id);
                reject(new AcpConnectionClosedError(`agy acp ${method} timed out after ${timeoutMs}ms`, -32000));
                this.close();
            }, timeoutMs);
            timer?.unref();
            this.pending.set(id, { resolve, reject, timer });
            this.child.stdin.write(`${JSON.stringify(frame)}\n`, (writeError) => {
                if (writeError) {
                    clearTimeout(timer);
                    this.pending.delete(id);
                    reject(new AcpConnectionClosedError(`failed to write ${method} to agy acp: ${writeError.message}`, -32000));
                }
            });
        });
    }
    /** Sends a notification (no id, no reply). */
    notify(method, params) {
        if (this.closed || !this.child.stdin || this.exitInfo)
            return;
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    }
    /** Kills the engine and fails every pending request. Idempotent. */
    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.rejectPending(new AcpConnectionClosedError('agy acp connection closed', -32000));
        this.child.kill('SIGTERM');
        this.killTimer = setTimeout(() => this.child.kill('SIGKILL'), 1000);
        this.killTimer.unref();
    }
    /** True once close() ran or the engine process exited. */
    isClosed() {
        return this.closed || this.exitInfo !== null;
    }
    ingest(chunk) {
        this.buffer += chunk;
        let newlineAt = this.buffer.indexOf('\n');
        while (newlineAt >= 0) {
            const line = this.buffer.slice(0, newlineAt).trim();
            this.buffer = this.buffer.slice(newlineAt + 1);
            if (line)
                this.handleLine(line);
            newlineAt = this.buffer.indexOf('\n');
        }
    }
    handleLine(line) {
        let value;
        try {
            value = JSON.parse(line);
        }
        catch {
            this.onDiagnostic?.('[agy acp] unparseable stdout line');
            return;
        }
        const frame = readObjectRecord(value);
        if (frame?.jsonrpc !== '2.0') {
            this.onDiagnostic?.('[agy acp] Invalid JSON-RPC frame on stdout');
            return;
        }
        if (typeof frame.method === 'string' && frame.method) {
            if (typeof frame.id === 'string' || typeof frame.id === 'number') {
                this.dispatchServerRequest({ id: frame.id, method: frame.method, params: frame.params });
                return;
            }
            if (frame.id !== undefined)
                return;
            const notification = { method: frame.method, params: frame.params };
            for (const subscriber of this.notificationSubscribers) {
                try {
                    subscriber(notification);
                }
                catch (error) {
                    this.onDiagnostic?.(`[agy acp] notification subscriber threw: ${String(error)}`);
                }
            }
            return;
        }
        if (typeof frame.id !== 'number')
            return;
        const pending = this.pending.get(frame.id);
        if (!pending)
            return;
        const error = readObjectRecord(frame.error);
        clearTimeout(pending.timer);
        this.pending.delete(frame.id);
        if (typeof error?.code === 'number' && typeof error.message === 'string') {
            pending.reject(new Error(`agy acp ${error.code}: ${error.message}`));
        }
        else if (Object.hasOwn(frame, 'result') && !Object.hasOwn(frame, 'error')) {
            pending.resolve(frame.result);
        }
        else {
            pending.reject(new Error('agy acp returned an invalid JSON-RPC response'));
            this.close();
        }
    }
    dispatchServerRequest(request) {
        const handler = this.requestHandlers.get(request.method);
        if (!handler) {
            // Answering with an empty result keeps the engine moving; the shape of
            // unknown requests is the engine's business, not ours.
            this.replyToServer(request.id, {});
            return;
        }
        Promise.resolve()
            .then(() => handler(request))
            .then((result) => this.replyToServer(request.id, result ?? {}), (error) => this.replyToServer(request.id, undefined, {
            code: -32603,
            message: error?.message ?? 'handler failed',
        }));
    }
    replyToServer(id, result, error) {
        if (this.closed || !this.child.stdin || this.exitInfo)
            return;
        const frame = { jsonrpc: '2.0', id };
        if (error)
            frame.error = error;
        else
            frame.result = result;
        this.child.stdin.write(`${JSON.stringify(frame)}\n`);
    }
    handleExit(code, signal, spawnError) {
        if (this.exitInfo)
            return;
        this.closed = true;
        this.exitInfo = { code, signal };
        clearTimeout(this.killTimer);
        const message = spawnError
            ? `agy acp failed to start: ${spawnError.message}`
            : `agy acp exited (code: ${code ?? 'signal ' + signal})`;
        this.rejectPending(new AcpConnectionClosedError(message, -32000));
        this.resolveExit(this.exitInfo);
        this.notificationSubscribers.clear();
        this.requestHandlers.clear();
    }
    rejectPending(error) {
        for (const pending of this.pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.pending.clear();
    }
}
//# sourceMappingURL=antigravity-acp-client.js.map