/**
 * ZCode Request Router
 *
 * Protocol correlation on top of a running engine: client request/response
 * correlation with timeouts, server-initiated request answering through an
 * injectable handler, and session event listener routing.
 *
 * The transport (write a line, ensure the engine runs) is injected, so the
 * router owns no process lifecycle. Product semantics — how to answer the
 * engine's callbacks — are injected too: the default handler answers
 * `session/requestRuntimePreferences` and returns an explicit -32601 for
 * everything else.
 *
 * @module zcode-request-router
 */
import { setTimeout as setTimeoutFn, clearTimeout as clearTimeoutFn } from 'node:timers';
import { encodeRequest, encodeResponse, isResponse, isServerRequest, parseProtocolLine, readNotificationSessionId, SESSION_LOST_METHOD, } from './zcode-codec.js';
/**
 * The default engine-callback policy, extracted from the original client.
 *
 * `session/requestRuntimePreferences` gets the minimal viable preferences
 * validated by the Phase 0.1 spike (docs/phase0-1-findings.md §5). Unsupported
 * engine callbacks get an explicit method-not-found error rather than silence
 * or an empty result: the engine recognizes -32601 as "client does not
 * implement this" and applies its own fallbacks, while an empty `{}` result
 * could be misread as approval for interaction/* requests.
 */
export function defaultServerRequestHandler(request) {
    if (request.method === 'session/requestRuntimePreferences') {
        return { result: { nativeSearchEnhancementsEnabled: false } };
    }
    return { error: { code: -32601, message: `Method not found: ${request.method}` } };
}
/**
 * Correlates client requests with responses and routes engine events.
 *
 * Consumers: the zcode protocol client facade (the only production consumer)
 * and `server/modules/providers/tests/zcode-request-router.test.ts`.
 */
export class RequestRouter {
    defaultTimeoutMs;
    transport;
    requestId = 0;
    pendingRequests = new Map();
    sessionListeners = new Map();
    serverRequestHandler = defaultServerRequestHandler;
    /**
     * Sees every session event the engine sends, before the per-session
     * listeners do, and independently of who listens to it. Consumers:
     * `zcode-runtime.provider`'s engine-turn presence, which has to keep
     * following a session after its run's listener was detached.
     */
    sessionEventObserver = null;
    constructor(transport, options = {}) {
        this.transport = transport;
        this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30000;
    }
    /**
     * Replaces the engine-callback policy. Tests inject stubs; production keeps
     * the default.
     */
    setServerRequestHandler(handler) {
        this.serverRequestHandler = handler;
    }
    /**
     * Installs (or replaces) the single observer of every session event.
     * Installed once by the runtime; tests leave it unset.
     */
    setSessionEventObserver(observer) {
        this.sessionEventObserver = observer;
    }
    /**
     * Sends a protocol request and returns the response.
     *
     * @param method - Protocol method name
     * @param params - Method parameters
     * @param timeout - Request timeout in milliseconds (0 for no timeout: use
     *   for the `sendText` command, whose turn completes on the event stream)
     * @returns Promise that resolves with the result or rejects with error
     */
    async request(method, params = {}, timeout = this.defaultTimeoutMs) {
        await this.transport.ensureRunning();
        const id = ++this.requestId;
        const request = { id, method, params };
        return new Promise((resolve, reject) => {
            let timeoutHandle = null;
            if (timeout > 0) {
                timeoutHandle = setTimeoutFn(() => {
                    this.pendingRequests.delete(id);
                    reject(new Error(`Request timeout after ${timeout}ms: ${method}`));
                }, timeout);
            }
            this.pendingRequests.set(id, {
                resolve: resolve,
                reject,
                timeout: timeoutHandle,
            });
            this.transport.writeLine(encodeRequest(request));
        });
    }
    /**
     * Feeds one complete stdout line from the engine through the codec and
     * dispatches it (server request, response, or notification).
     */
    handleLine(line) {
        const message = parseProtocolLine(line);
        if (!message) {
            console.warn(`[ZCode Protocol] Failed to parse stdout line: ${line.slice(0, 100)}`);
            return;
        }
        if (isServerRequest(message)) {
            void this.handleServerRequest(message);
        }
        else if (isResponse(message)) {
            this.handleResponse(message);
        }
        else {
            this.handleNotification(message);
        }
    }
    /**
     * Rejects every in-flight request (engine crash or shutdown).
     */
    failAllPending(reason) {
        for (const pending of this.pendingRequests.values()) {
            if (pending.timeout)
                clearTimeoutFn(pending.timeout);
            pending.reject(reason);
        }
        this.pendingRequests.clear();
    }
    /**
     * Notifies every registered session listener that the engine connection was
     * lost, with a synthetic per-session notification. Runs waiting runs fail
     * fast instead of timing out against an engine that no longer knows their
     * sessions.
     *
     * The session-event observer gets one session-less notification of the same
     * kind: it also tracks sessions no listener is attached to any more, and a
     * dead engine ends every turn it was running.
     */
    notifySessionLost(code, signal, stderrTail = '') {
        for (const [sessionId, listeners] of this.sessionListeners) {
            for (const listener of listeners) {
                try {
                    listener({
                        method: SESSION_LOST_METHOD,
                        params: { sessionId, code, signal, stderrTail },
                    });
                }
                catch (error) {
                    console.error(`[ZCode Protocol] Session-lost listener error for ${sessionId}:`, error);
                }
            }
        }
        if (this.sessionEventObserver) {
            try {
                this.sessionEventObserver({
                    method: SESSION_LOST_METHOD,
                    params: { sessionId: null, code, signal, stderrTail },
                });
            }
            catch (error) {
                console.error('[ZCode Protocol] Session-lost observer error:', error);
            }
        }
    }
    /**
     * Registers a listener for one ZCode session's events.
     */
    addSessionListener(sessionId, listener) {
        const listeners = this.sessionListeners.get(sessionId) ?? [];
        listeners.push(listener);
        this.sessionListeners.set(sessionId, listeners);
    }
    /**
     * Removes one listener registration; the listener identity must be the
     * same function that was registered.
     */
    removeSessionListener(sessionId, listener) {
        const listeners = this.sessionListeners.get(sessionId);
        if (!listeners) {
            return;
        }
        const next = listeners.filter((registered) => registered !== listener);
        if (next.length > 0) {
            this.sessionListeners.set(sessionId, next);
        }
        else {
            this.sessionListeners.delete(sessionId);
        }
    }
    async handleServerRequest(request) {
        console.debug(`[ZCode Protocol] Received server request: ${request.method}`);
        let answer;
        try {
            answer = await this.serverRequestHandler(request);
        }
        catch (error) {
            answer = {
                error: {
                    code: -32603,
                    message: `Server request handler failed: ${error instanceof Error ? error.message : String(error)}`,
                },
            };
        }
        this.transport.writeLine(encodeResponse(request.id, answer));
    }
    handleResponse(response) {
        const pending = this.pendingRequests.get(response.id);
        if (!pending) {
            console.warn(`[ZCode Protocol] Received response for unknown request id: ${response.id}`);
            return;
        }
        if (pending.timeout) {
            clearTimeoutFn(pending.timeout);
        }
        this.pendingRequests.delete(response.id);
        if ('error' in response && response.error) {
            const error = new Error(response.error.message);
            error.code = response.error.code;
            error.data = response.error.data;
            pending.reject(error);
        }
        else {
            pending.resolve(response.result);
        }
    }
    handleNotification(notification) {
        console.debug(`[ZCode Protocol] Received notification: ${notification.method}`);
        if (notification.method === 'session/event') {
            const sessionId = readNotificationSessionId(notification.params);
            if (sessionId) {
                this.routeSessionEvent(sessionId, notification);
            }
        }
    }
    routeSessionEvent(sessionId, notification) {
        if (this.sessionEventObserver) {
            try {
                this.sessionEventObserver(notification);
            }
            catch (error) {
                console.error(`[ZCode Protocol] Session event observer error for ${sessionId}:`, error);
            }
        }
        const listeners = this.sessionListeners.get(sessionId);
        if (listeners) {
            for (const listener of listeners) {
                try {
                    listener(notification);
                }
                catch (error) {
                    console.error(`[ZCode Protocol] Session event listener error for ${sessionId}:`, error);
                }
            }
        }
    }
}
//# sourceMappingURL=zcode-request-router.js.map