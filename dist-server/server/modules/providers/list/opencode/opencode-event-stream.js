/**
 * OpenCode Event Stream
 *
 * One `GET /api/event` server-sent-events connection per cloudcli process,
 * fanned out to subscribers. The stream is global on the server side (every
 * session, every directory), so consumers filter by `data.sessionID`.
 *
 * The connection loop re-resolves the endpoint on every (re)connect, which
 * is what lets it follow the supervisor to a respawned server on a new port.
 * Drops reconnect with exponential backoff; `onReconnect` lets the runtime
 * reconcile runs whose terminal event may have been missed in the gap.
 *
 * Parsing is hand-rolled (a few dozen lines) rather than a dependency: the
 * server emits `data: <json>` frames separated by blank lines plus
 * `: heartbeat` comments, nothing else.
 *
 * @module opencode-event-stream
 */
/**
 * Parses a buffered SSE text chunk into complete frames, returning the
 * leftover partial frame. Exported for the stream's unit tests.
 *
 * Consumer: opencode event stream (and its tests).
 */
export function splitSseFrames(buffer) {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const frames = [];
    let rest = normalized;
    let separator;
    while ((separator = rest.indexOf('\n\n')) >= 0) {
        frames.push(rest.slice(0, separator));
        rest = rest.slice(separator + 2);
    }
    return { frames, rest };
}
/**
 * Reads the `data:` payload of one frame as an event envelope; comments,
 * `event:`/`id:`/`retry:` fields, and non-JSON payloads yield null.
 */
function parseSseFrame(frame) {
    const dataLines = [];
    for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''));
        }
    }
    if (dataLines.length === 0) {
        return null;
    }
    try {
        const parsed = JSON.parse(dataLines.join('\n'));
        if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
            return null;
        }
        return parsed;
    }
    catch {
        return null;
    }
}
/**
 * Long-lived subscriber to the service's event feed.
 *
 * Consumer: opencode runtime (module-level singleton); tests construct their
 * own against a fake SSE server.
 */
export class OpenCodeEventStream {
    resolveEndpoint;
    fetchImpl;
    backoffBaseMs;
    backoffMaxMs;
    listeners = new Set();
    reconnectListeners = new Set();
    openWaiters = new Set();
    controller = null;
    wakeSleep = null;
    loop = null;
    stopped = false;
    stateValue = 'idle';
    constructor(resolveEndpoint, dependencies = {}) {
        this.resolveEndpoint = resolveEndpoint;
        this.fetchImpl = dependencies.fetch ?? fetch;
        this.backoffBaseMs = dependencies.backoffBaseMs ?? 500;
        this.backoffMaxMs = dependencies.backoffMaxMs ?? 10_000;
    }
    get state() {
        return this.stateValue;
    }
    /** Starts the connect loop; later calls are no-ops while it runs. */
    start() {
        if (this.loop) {
            return;
        }
        this.stopped = false;
        this.loop = this.runLoop().finally(() => {
            this.loop = null;
        });
    }
    /** Aborts the live connection and stops reconnecting. */
    stop() {
        this.stopped = true;
        this.stateValue = 'stopped';
        this.controller?.abort();
        this.controller = null;
        this.wakeSleep?.();
        const stoppedError = new Error('event stream is stopped');
        for (const waiter of this.openWaiters) {
            waiter.reject(stoppedError);
        }
        this.openWaiters.clear();
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    /** Fires once per successful connection that follows a drop (never on the first connect). */
    onReconnect(listener) {
        this.reconnectListeners.add(listener);
        return () => {
            this.reconnectListeners.delete(listener);
        };
    }
    /**
     * Resolves once the stream is open — immediately when it already is.
     * Senders await this before posting a prompt so the feed cannot miss the
     * first events of a run. Waiters are released unresolved-free on stop
     * (callers fail on their own timeouts instead of hanging here).
     */
    connected() {
        if (this.stateValue === 'open') {
            return Promise.resolve();
        }
        if (this.stopped) {
            return Promise.reject(new Error('event stream is stopped'));
        }
        return new Promise((resolve, reject) => {
            this.openWaiters.add({ resolve, reject });
        });
    }
    async runLoop() {
        let attempts = 0;
        let hadConnection = false;
        while (!this.stopped) {
            this.stateValue = 'connecting';
            const controller = new AbortController();
            this.controller = controller;
            try {
                const endpoint = await this.resolveEndpoint();
                if (this.stopped) {
                    break;
                }
                const response = await this.fetchImpl(`${endpoint.url}/api/event`, {
                    headers: { authorization: endpoint.authorization, accept: 'text/event-stream' },
                    signal: controller.signal,
                });
                if (!response.ok || !response.body) {
                    throw new Error(`event stream responded with ${response.status}`);
                }
                this.stateValue = 'open';
                attempts = 0;
                for (const waiter of this.openWaiters) {
                    waiter.resolve();
                }
                this.openWaiters.clear();
                if (hadConnection) {
                    for (const listener of this.reconnectListeners) {
                        try {
                            listener();
                        }
                        catch (error) {
                            console.warn('[OpenCode] event stream reconnect listener failed:', error);
                        }
                    }
                }
                hadConnection = true;
                await this.consume(response.body);
            }
            catch (error) {
                // Warn once per failure streak: a service that stays down must not
                // flood the log on every backoff retry.
                if (!this.stopped && !controller.signal.aborted && attempts === 0) {
                    console.warn('[OpenCode] event stream dropped:', error instanceof Error ? error.message : error);
                }
            }
            finally {
                if (this.controller === controller) {
                    this.controller = null;
                }
            }
            if (this.stopped) {
                break;
            }
            attempts += 1;
            await this.sleep(Math.min(this.backoffMaxMs, this.backoffBaseMs * 2 ** (attempts - 1)));
        }
        this.stateValue = 'stopped';
    }
    async consume(body) {
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) {
                    return;
                }
                buffer += decoder.decode(value, { stream: true });
                const { frames, rest } = splitSseFrames(buffer);
                buffer = rest;
                for (const frame of frames) {
                    const event = parseSseFrame(frame);
                    if (event) {
                        this.dispatch(event);
                    }
                }
            }
        }
        finally {
            reader.releaseLock();
        }
    }
    dispatch(event) {
        for (const listener of this.listeners) {
            try {
                listener(event);
            }
            catch (error) {
                console.warn(`[OpenCode] event listener failed on ${event.type}:`, error);
            }
        }
    }
    sleep(ms) {
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.wakeSleep = null;
                resolve();
            }, ms);
            timer.unref?.();
            this.wakeSleep = () => {
                clearTimeout(timer);
                this.wakeSleep = null;
                resolve();
            };
        });
    }
}
//# sourceMappingURL=opencode-event-stream.js.map