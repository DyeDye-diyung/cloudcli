/**
 * Antigravity ACP Pending Card Bridge
 *
 * The registry that turns agy's two user-interrupts — a
 * `session/request_permission` frame and a parked `ask_question` — into the
 * same pending-card flow the other providers use: a `permission_request`
 * writer frame shows the card, `permissions.listPending` replays it after a
 * reload, and the chat gateway's `resolveToolApproval` fans decisions into
 * {@link AntigravityAcpCardBridge.resolve}. Frames are probe-verified against
 * agy 1.5.14, which waits indefinitely for a permission answer (no timeout,
 * no re-announcement). The bridge denies and retracts unanswered cards at expiry.
 *
 * The card shape mirrors zcode's `PendingPermissionView` (that type is
 * zcode-local, and cross-provider imports only go through barrels that do not
 * expose it), because the chat gateway renders both through the same panel
 * registry keyed by `toolName`.
 *
 * @module antigravity-acp-bridge
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createNormalizedMessage, generateMessageId } from '../../../../shared/utils.js';
const PENDING_CARD_TTL_MS = 30 * 60 * 1000;
const RECENTLY_SETTLED_TTL_MS = 5 * 60 * 1000;
const RECENTLY_SETTLED_MAX = 200;
const MAX_APPROVAL_NOTE_LENGTH = 16_000;
/** Owns pending-card deadlines and settlement for the runtime and its gateway tests. */
export class AntigravityAcpCardBridge {
    ttlMs;
    onCardAdded;
    cards = new Map();
    inFlightClaims = new Map();
    recentlySettled = new Map();
    constructor(ttlMs = PENDING_CARD_TTL_MS, onCardAdded) {
        this.ttlMs = ttlMs;
        this.onCardAdded = onCardAdded;
    }
    add(card) {
        if (this.cards.has(card.requestId))
            throw new Error('Duplicate ACP card request ID');
        this.recentlySettled.delete(card.requestId);
        const delay = Math.max(0, card.receivedAt.getTime() + this.ttlMs - Date.now());
        const timer = setTimeout(() => this.finish(card.requestId, { allow: false, expired: true }), delay);
        timer.unref();
        this.cards.set(card.requestId, { ...card, timer });
        if (delay > 0)
            this.onCardAdded?.();
    }
    /** Resolves a live card once. A response at or after the deadline expires it. */
    resolve(requestId, decision) {
        if (this.inFlightClaims.has(requestId))
            return false;
        const card = this.cards.get(requestId);
        if (!card)
            return false;
        if (Date.now() >= card.receivedAt.getTime() + this.ttlMs) {
            this.finish(requestId, { allow: false, expired: true });
            return false;
        }
        return this.finish(requestId, decision);
    }
    /**
     * Resolves a card atomically and returns a structured receipt.
     *
     * Returns `null` when `requestId` does not belong to this bridge so the
     * runtime dispatcher can try other providers. Pre-commit validation or note
     * delivery preflight failures leave the card pending (`decisionCommitted: false`)
     * so the user's draft and native allow/deny actions remain intact.
     */
    async resolveWithReceipt(requestId, decision) {
        this.pruneRecentlySettled();
        const inFlightSessionId = this.inFlightClaims.get(requestId);
        if (inFlightSessionId !== undefined) {
            return {
                ok: false,
                requestId,
                sessionId: inFlightSessionId,
                provider: 'antigravity',
                status: 'already_resolved',
                decisionCommitted: false,
                noteAccepted: false,
                noteStage: 'none',
                noteTiming: null,
                code: 'ALREADY_RESOLVED',
                error: 'This approval request is already being processed.',
            };
        }
        const card = this.cards.get(requestId);
        if (!card) {
            const settled = this.recentlySettled.get(requestId);
            if (!settled)
                return null;
            if (settled.reason === 'expired') {
                return {
                    ok: false,
                    requestId,
                    sessionId: settled.sessionId,
                    provider: 'antigravity',
                    status: 'expired',
                    decisionCommitted: false,
                    noteAccepted: false,
                    noteStage: 'none',
                    noteTiming: null,
                    code: 'APPROVAL_EXPIRED',
                    error: 'This approval request has expired.',
                };
            }
            return {
                ok: false,
                requestId,
                sessionId: settled.sessionId,
                provider: 'antigravity',
                status: 'already_resolved',
                decisionCommitted: false,
                noteAccepted: false,
                noteStage: 'none',
                noteTiming: null,
                code: 'ALREADY_RESOLVED',
                error: 'This approval request has already been handled.',
            };
        }
        if (Date.now() >= card.receivedAt.getTime() + this.ttlMs) {
            this.finish(requestId, { allow: false, expired: true });
            return {
                ok: false,
                requestId,
                sessionId: card.sessionId,
                provider: 'antigravity',
                status: 'expired',
                decisionCommitted: false,
                noteAccepted: false,
                noteStage: 'none',
                noteTiming: null,
                code: 'APPROVAL_EXPIRED',
                error: 'This approval request has expired.',
            };
        }
        const rawNote = typeof decision.note === 'string' ? decision.note : '';
        const trimmedNote = rawNote.trim();
        if (decision.requireNote && trimmedNote.length === 0) {
            return {
                ok: false,
                requestId,
                sessionId: card.sessionId,
                provider: 'antigravity',
                status: 'validation_error',
                decisionCommitted: false,
                noteAccepted: false,
                noteStage: 'none',
                noteTiming: null,
                code: 'NOTE_REQUIRED',
                error: 'A non-empty note is required for this action.',
            };
        }
        if (trimmedNote.length > MAX_APPROVAL_NOTE_LENGTH) {
            return {
                ok: false,
                requestId,
                sessionId: card.sessionId,
                provider: 'antigravity',
                status: 'validation_error',
                decisionCommitted: false,
                noteAccepted: false,
                noteStage: 'none',
                noteTiming: null,
                code: 'NOTE_TOO_LONG',
                error: `Note must be at most ${MAX_APPROVAL_NOTE_LENGTH} characters.`,
            };
        }
        if (trimmedNote.length === 0) {
            const settledNow = this.finish(requestId, {
                allow: Boolean(decision.allow),
                updatedInput: decision.updatedInput,
                message: decision.message,
                rememberEntry: decision.rememberEntry,
            });
            if (!settledNow) {
                return {
                    ok: false,
                    requestId,
                    sessionId: card.sessionId,
                    provider: 'antigravity',
                    status: 'already_resolved',
                    decisionCommitted: false,
                    noteAccepted: false,
                    noteStage: 'none',
                    noteTiming: null,
                    code: 'ALREADY_RESOLVED',
                    error: 'This approval request has already been handled.',
                };
            }
            return {
                ok: true,
                requestId,
                sessionId: card.sessionId,
                provider: 'antigravity',
                status: 'resolved',
                decisionCommitted: true,
                noteAccepted: false,
                noteStage: 'none',
                noteTiming: null,
            };
        }
        if (!card.settleWithNote) {
            return {
                ok: false,
                requestId,
                sessionId: card.sessionId,
                provider: 'antigravity',
                status: 'unsupported',
                decisionCommitted: false,
                noteAccepted: false,
                noteStage: 'failed',
                noteTiming: null,
                code: 'APPROVAL_NOTE_UNSUPPORTED',
                error: 'This approval card does not support attaching a note.',
            };
        }
        if (card.prepareNoteDelivery) {
            const preflight = card.prepareNoteDelivery(decision, trimmedNote);
            if (!preflight.ok) {
                return {
                    ok: false,
                    requestId,
                    sessionId: card.sessionId,
                    provider: 'antigravity',
                    status: 'note_delivery_failed',
                    decisionCommitted: false,
                    noteAccepted: false,
                    noteStage: 'failed',
                    noteTiming: null,
                    code: preflight.code ?? 'NOTE_DELIVERY_UNAVAILABLE',
                    error: preflight.error,
                };
            }
        }
        // Synchronous atomic claim: no other tab, click, or WS frame can handle this
        // card once removed from `cards` and added to `inFlightClaims`.
        this.inFlightClaims.set(requestId, card.sessionId);
        this.cards.delete(requestId);
        clearTimeout(card.timer);
        this.recordSettled(requestId, card.sessionId, decision);
        try {
            retractCard(card);
            return await card.settleWithNote({
                allow: Boolean(decision.allow),
                updatedInput: decision.updatedInput,
                message: decision.message,
                rememberEntry: decision.rememberEntry,
                note: trimmedNote,
                requireNote: decision.requireNote,
            }, trimmedNote);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                ok: false,
                requestId,
                sessionId: card.sessionId,
                provider: 'antigravity',
                status: 'note_delivery_failed',
                decisionCommitted: true,
                noteAccepted: false,
                noteStage: 'failed',
                noteTiming: null,
                code: 'NOTE_DELIVERY_FAILED',
                error: message,
            };
        }
        finally {
            this.inFlightClaims.delete(requestId);
        }
    }
    /** The pending cards for one app session, in the gateway's replay shape. */
    listForSession(sessionId) {
        const pending = [];
        for (const card of this.cards.values()) {
            if (card.sessionId !== sessionId)
                continue;
            pending.push({
                requestId: card.requestId,
                toolName: card.toolName,
                toolId: card.toolId,
                input: card.input,
                context: card.context,
                sessionId: card.sessionId,
                receivedAt: card.receivedAt,
            });
        }
        return pending;
    }
    /** Whether the session still holds any answerable card. */
    hasForSession(sessionId) {
        for (const card of this.cards.values()) {
            if (card.sessionId === sessionId)
                return true;
        }
        return false;
    }
    /**
     * Settles every card of a session from outside the gateway (an abort, a
     * dead run). Returns the ids of the cards whose waiters were settled.
     */
    retractAllForSession(sessionId, outcome) {
        const settled = [];
        for (const card of [...this.cards.values()]) {
            if (card.sessionId !== sessionId)
                continue;
            this.finish(card.requestId, outcome);
            settled.push(card.requestId);
        }
        return settled;
    }
    finish(requestId, outcome) {
        const card = this.cards.get(requestId);
        if (!card)
            return false;
        this.cards.delete(requestId);
        clearTimeout(card.timer);
        this.recordSettled(requestId, card.sessionId, outcome);
        try {
            retractCard(card);
        }
        finally {
            card.settle(outcome);
        }
        return true;
    }
    recordSettled(requestId, sessionId, outcome) {
        const reason = outcome.expired
            ? 'expired'
            : outcome.aborted
                ? 'aborted'
                : outcome.message === 'The ACP connection closed.' || outcome.message === 'The turn was closed.'
                    ? 'closed'
                    : 'resolved';
        this.recentlySettled.set(requestId, { reason, sessionId, settledAt: Date.now() });
        this.pruneRecentlySettled();
    }
    pruneRecentlySettled() {
        const cutoff = Date.now() - RECENTLY_SETTLED_TTL_MS;
        for (const [id, record] of this.recentlySettled) {
            if (record.settledAt < cutoff) {
                this.recentlySettled.delete(id);
            }
        }
        while (this.recentlySettled.size > RECENTLY_SETTLED_MAX) {
            const oldest = this.recentlySettled.keys().next().value;
            if (oldest === undefined)
                break;
            this.recentlySettled.delete(oldest);
        }
    }
}
/** Retraction through the showing run's writer, so live cards come down. */
function retractCard(card) {
    card.writer.send(createNormalizedMessage({
        id: generateMessageId('antigravity'),
        kind: 'permission_cancelled',
        requestId: card.requestId,
        sessionId: card.frameSessionId ?? card.sessionId,
        provider: 'antigravity',
    }));
}
function notifyPendingCard() {
    const stateDir = process.env.CLOUDCLI_STATE_DIR;
    if (!stateDir)
        return;
    const script = join(stateDir, '..', 'wxpush-stdio.py');
    // An alert must never hold up or change the approval. The helper sends fixed text.
    const reportFailure = () => console.warn('[Antigravity] Approval WeChat notification was not confirmed.');
    try {
        execFile('/usr/bin/python3', ['-I', '-B', script, '--approval-required'], { timeout: 8000 }, (error) => {
            if (error)
                reportFailure();
        });
    }
    catch {
        reportFailure();
    }
}
/** Shared by Antigravity runtime turns and the gateway's approval handlers. */
export const antigravityAcpCards = new AntigravityAcpCardBridge(undefined, notifyPendingCard);
/**
 * Formats the structured answers the AskUserQuestion panel submits
 * (`updatedInput.answers`, keyed by question text) into the free text the
 * answer turn carries, mirroring the acknowledgement prose other engines
 * write into their tool results. Used by the Antigravity ACP runtime.
 */
export function formatQuestionAnswers(answers) {
    const record = answers && typeof answers === 'object' && !Array.isArray(answers)
        ? answers
        : null;
    const entries = record ? Object.entries(record) : [];
    const answered = entries
        .filter(([, value]) => typeof value === 'string' && value.trim())
        .map(([question, value]) => `Q: ${question}\nA: ${String(value).trim()}`);
    if (answered.length === 0) {
        return 'The user did not provide answers to these questions. Continue using your best judgment.';
    }
    return `User has answered your questions:\n${answered.join('\n')}`;
}
//# sourceMappingURL=antigravity-acp-bridge.js.map