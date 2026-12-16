/**
 * Narrowing a flat message down to one kind.
 *
 * Construction is already kind-checked (`messageKinds.ts`), but reading is
 * not: `NormalizedMessage` stays flat so the hundreds of existing consumers
 * keep compiling. These predicates are how a consumer opts into the same
 * discipline one call site at a time — after `isToolUseMessage(message)` the
 * compiler knows `toolName` is available and, just as usefully, that
 * `newSessionId` is not.
 *
 * Migrating a consumer means replacing `message.kind === 'tool_use'` with
 * `isToolUseMessage(message)`; nothing has to move in one go.
 *
 * They are written out one per kind rather than generated from a generic
 * helper because a generic `K` defeats the narrowing: TypeScript cannot prove
 * `MessageOfKind<K>` is assignable to `NormalizedMessage` for an unresolved
 * `K`, so the predicate silently degrades to telling the compiler nothing.
 */
export function isTextMessage(m) {
    return m.kind === 'text';
}
export function isThinkingMessage(m) {
    return m.kind === 'thinking';
}
export function isStreamDeltaMessage(m) {
    return m.kind === 'stream_delta';
}
export function isStreamEndMessage(m) {
    return m.kind === 'stream_end';
}
export function isToolUseMessage(m) {
    return m.kind === 'tool_use';
}
export function isToolResultMessage(m) {
    return m.kind === 'tool_result';
}
export function isErrorMessage(m) {
    return m.kind === 'error';
}
export function isCompleteMessage(m) {
    return m.kind === 'complete';
}
export function isStatusMessage(m) {
    return m.kind === 'status';
}
export function isPermissionRequestMessage(m) {
    return m.kind === 'permission_request';
}
export function isPermissionResolvedMessage(m) {
    return m.kind === 'permission_resolved';
}
export function isPermissionCancelledMessage(m) {
    return m.kind === 'permission_cancelled';
}
export function isSessionCreatedMessage(m) {
    return m.kind === 'session_created';
}
export function isHistoryTruncatedMessage(m) {
    return m.kind === 'history_truncated';
}
export function isTaskNotificationMessage(m) {
    return m.kind === 'task_notification';
}
//# sourceMappingURL=messageNarrowing.js.map