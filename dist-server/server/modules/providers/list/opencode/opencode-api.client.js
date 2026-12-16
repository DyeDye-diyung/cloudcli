/**
 * OpenCode Service API Client
 *
 * Thin typed wrapper over the handful of `opencode serve` HTTP endpoints the
 * runtime drives (verified against v2.0.31 with live probes): session
 * creation, model/agent/permission switches, prompting, interruption, and
 * the permission/form replies that answer the interactive cards.
 *
 * Every call authenticates with HTTP Basic (`opencode:<password>`) — the
 * scheme the CLI's own standalone server uses — and surfaces non-2xx answers
 * as `OpenCodeApiError` so callers can tell "session gone" from "service down".
 *
 * @module opencode-api.client
 */
//----------------- ENDPOINT & MODEL REFERENCES ------------
/** Ceiling for one API round trip; prompt/interrupt calls are short by design. */
const REQUEST_TIMEOUT_MS = 30_000;
/**
 * Parses the `provider/model` or `provider/model#variant` string the UI and
 * catalog use into the object the service API requires (a plain string is
 * rejected with "Expected Model.Ref").
 *
 * Consumer: opencode runtime.
 */
export function parseOpenCodeModelRef(model, variant) {
    const trimmed = model.trim();
    if (!trimmed) {
        return null;
    }
    const [withoutVariant, inlineVariant] = trimmed.split('#', 2);
    const slash = withoutVariant.indexOf('/');
    if (slash <= 0 || slash === withoutVariant.length - 1) {
        return null;
    }
    const ref = {
        providerID: withoutVariant.slice(0, slash),
        id: withoutVariant.slice(slash + 1),
    };
    const resolvedVariant = (variant ?? inlineVariant ?? '').trim();
    if (resolvedVariant) {
        ref.variant = resolvedVariant;
    }
    return ref;
}
// ---------------------------
/**
 * A non-2xx answer from the service.
 *
 * Consumer: opencode runtime and interaction bridge (map 404 on a session to
 * "session gone", everything else to a surfaced error).
 */
export class OpenCodeApiError extends Error {
    status;
    body;
    constructor(method, path, status, body) {
        const detail = typeof body === 'object' && body !== null && 'message' in body
            ? String(body.message)
            : typeof body === 'string' && body.trim()
                ? body.trim().slice(0, 200)
                : '';
        super(`OpenCode API ${method} ${path} failed with ${status}${detail ? `: ${detail}` : ''}`);
        this.name = 'OpenCodeApiError';
        this.status = status;
        this.body = body;
    }
}
/**
 * Typed client bound to one endpoint.
 *
 * Consumers: opencode runtime (session/prompt/interrupt), opencode
 * interaction bridge (permission/form replies). Tests inject `fetch`.
 */
export class OpenCodeApiClient {
    endpoint;
    fetchImpl;
    constructor(endpoint, dependencies = {}) {
        this.endpoint = endpoint;
        this.fetchImpl = dependencies.fetch ?? fetch;
    }
    /** `POST /api/session` — anchored to `directory`; returns the new session id. */
    async createSession(input) {
        const body = { location: { directory: input.directory } };
        if (input.title) {
            body.title = input.title;
        }
        const result = await this.request('POST', '/api/session', body);
        const id = result?.data?.id;
        if (typeof id !== 'string' || !id) {
            throw new OpenCodeApiError('POST', '/api/session', 200, 'response carried no session id');
        }
        return { id };
    }
    /** `POST /api/session/:id/model` — persists the model (+ variant) for later prompts. */
    async switchModel(sessionId, model) {
        await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/model`, { model });
    }
    /** `POST /api/session/:id/agent` — `plan` (read-only) or `build`. */
    async switchAgent(sessionId, agent) {
        await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/agent`, { agent });
    }
    /** `PATCH /api/session/:id` — replaces the session's permission rule list. */
    async setPermissions(sessionId, permissions) {
        await this.request('PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { permissions });
    }
    /** `POST /api/session/:id/prompt` — enqueues the user turn; events report progress. */
    async prompt(sessionId, input) {
        const body = { text: input.text };
        if (input.files && input.files.length > 0) {
            body.files = input.files;
        }
        const result = await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/prompt`, body);
        const messageId = result?.data?.id;
        return { messageId: typeof messageId === 'string' ? messageId : null };
    }
    /**
     * `POST /api/session/:id/compact` — queues a manual compaction of the
     * session. It runs as an execution of its own and reports
     * `session.compaction.*` events; returns the queued input's id.
     */
    async compact(sessionId) {
        const result = await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/compact`, {});
        const inputId = result?.data?.id;
        return { inputId: typeof inputId === 'string' ? inputId : null };
    }
    /** `POST /api/session/:id/interrupt` — true when a run was actually stopped. */
    async interrupt(sessionId) {
        const result = await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/interrupt`);
        return result?.interrupted === true;
    }
    /** `POST /api/session/:id/permission/:requestId/reply`. */
    async replyPermission(sessionId, requestId, reply) {
        await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`, reply);
    }
    /** `POST /api/session/:id/form/:formId/reply`. */
    async replyForm(sessionId, formId, answer) {
        await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}/reply`, { answer });
    }
    /**
     * `DELETE /api/session/:id/form/:formId[?message=…]` — dismisses the form.
     * A message (query string, per the server handler) turns the dismissal into
     * model-facing feedback so the model continues; without one the question
     * tool treats it as a hard cancel.
     */
    async cancelForm(sessionId, formId, message) {
        const query = message ? `?message=${encodeURIComponent(message)}` : '';
        await this.request('DELETE', `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}${query}`);
    }
    /**
     * `DELETE /api/session/:id` — removes the session and its children. The
     * side question uses it to take its ephemeral fork back off disk once the
     * answer is in, so the engine store never keeps a copy of the conversation.
     */
    async deleteSession(sessionId) {
        await this.request('DELETE', `/api/session/${encodeURIComponent(sessionId)}`);
    }
    /**
     * `GET /api/session/:id` — the session row. `outcome` and `time.idle` are
     * set once a run has finished (the runtime uses them to reconcile a run
     * whose terminal event was missed during a stream drop); `tokens` are the
     * session's running totals.
     */
    async getSession(sessionId) {
        const result = await this.request('GET', `/api/session/${encodeURIComponent(sessionId)}`);
        const data = result?.data ?? {};
        const time = (data.time ?? {});
        const tokens = (data.tokens ?? null);
        const cache = (tokens?.cache ?? {});
        const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
        return {
            outcome: typeof data.outcome === 'string' ? data.outcome : null,
            idleAt: typeof time.idle === 'number' ? time.idle : null,
            tokens: tokens
                ? {
                    input: num(tokens.input),
                    output: num(tokens.output),
                    reasoning: num(tokens.reasoning),
                    cacheRead: num(cache.read),
                    cacheWrite: num(cache.write),
                }
                : null,
        };
    }
    /**
     * `GET /api/session/:id/message` — the session's messages in transcript
     * order. Only ids matter for the fork translation, but the read returns the
     * full rows; the sort mirrors the engine's chronological reply so the
     * neighbor lookup behind an anchor cut is the true next message.
     */
    async listSessionMessages(sessionId) {
        const result = await this.request('GET', `/api/session/${encodeURIComponent(sessionId)}/message`);
        const rows = Array.isArray(result?.data) ? result.data : [];
        const messages = rows
            .filter((row) => typeof row === 'object' && row !== null && typeof row.id === 'string')
            .map((row) => {
            const record = row;
            const time = (record.time ?? {});
            const created = typeof time.created === 'number' ? time.created : 0;
            return { id: record.id, created };
        });
        messages.sort((left, right) => left.created - right.created);
        return messages.map(({ id }) => ({ id }));
    }
    /**
     * `POST /api/session/:id/fork` — copies the session into a new child one.
     * `before` is the message the copy stops AT (exclusive of it); omitting it
     * copies the whole conversation. The engine refuses an empty session.
     */
    async forkSession(sessionId, input = {}) {
        const body = {};
        if (input.before) {
            body.before = input.before;
        }
        const result = await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/fork`, body);
        const data = result?.data ?? {};
        const id = typeof data.id === 'string' ? data.id : '';
        if (!id) {
            throw new OpenCodeApiError('POST', `/api/session/${encodeURIComponent(sessionId)}/fork`, 200, 'response carried no forked session id');
        }
        return {
            id,
            title: typeof data.title === 'string' ? data.title : undefined,
        };
    }
    async request(method, path, body) {
        const response = await this.fetchImpl(`${this.endpoint.url}${path}`, {
            method,
            headers: {
                authorization: this.endpoint.authorization,
                ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            // A half-dead service must not hold a chat send for the network stack's
            // default (~5 min) timeout; every call here is a short API round trip.
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const text = await response.text();
        let parsed = text;
        if (text) {
            try {
                parsed = JSON.parse(text);
            }
            catch {
                parsed = text;
            }
        }
        if (!response.ok) {
            throw new OpenCodeApiError(method, path, response.status, parsed);
        }
        return (text ? parsed : undefined);
    }
}
//# sourceMappingURL=opencode-api.client.js.map