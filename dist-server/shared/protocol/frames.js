/**
 * The frames a websocket client receives, as one discriminated union.
 *
 * Provider messages travel as `NormalizedMessage`; the gateway adds its own
 * frames on top. Three of those gateway payloads had never been described
 * anywhere — the client read `lastSeq`, `stale`, `code` and the rest straight
 * off an index signature, so nothing could tell a typo from a real field, nor
 * a field that exists on a different frame from one that exists on this one.
 *
 * `ServerEvent` below has no index signature on purpose. Reading a field means
 * first establishing which frame you have.
 */
/** Shared transport budgets used by the gateway replay log and client gap buffer. */
export const CHAT_REPLAY_LIMITS = {
    events: 5000,
    eventBytes: 1024 * 1024,
    sessionBytes: 8 * 1024 * 1024,
    totalBytes: 32 * 1024 * 1024,
};
//# sourceMappingURL=frames.js.map