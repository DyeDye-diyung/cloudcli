/**
 * Which fields each message kind may carry.
 *
 * `NormalizedMessage` stays flat on the reading side: hundreds of call sites
 * take one and ask it questions, and turning it into a hard union would be a
 * single breaking rewrite of all of them. The discipline is applied where it
 * costs nothing and catches the most — at construction. A `text` message
 * cannot be built with `toolName`, a `tool_use` cannot be built with
 * `newSessionId`, and the compiler says so at the line that did it.
 *
 * The envelope below is what every kind carries; the map adds each kind's own
 * fields. `NormalizedMessage` remains the union of all of them, so consumers
 * are unaffected and can be narrowed one at a time with the predicates in
 * `messageNarrowing.ts`.
 */
const _everyKindIsDescribed = true;
void _everyKindIsDescribed;
/**
 * Kinds that can appear in a stored transcript.
 *
 * These are the rows that exist twice — once as a live frame while the run is
 * in flight, once as a persisted row a later history read returns. The client
 * has to recognise the two as the same row, so their `id` must be derived
 * from something the engine itself stores: same record, same id, every read,
 * on both paths. Every other kind describes a run in flight and is never read
 * back, so a throwaway id is fine there.
 */
export const TRANSCRIPT_ROW_KINDS = [
    'text',
    'thinking',
    'tool_use',
    'tool_result',
    'task_notification',
];
/**
 * The marker every randomly generated message id starts with.
 *
 * A random id is legitimate on a frame that exists only while a run is in
 * flight, and never on a row a later history read has to match. Making the
 * two kinds of id tell themselves apart is what lets the contract gate catch
 * the mistake in the `.js` runtimes the compiler cannot inspect.
 */
export const VOLATILE_MESSAGE_ID_PREFIX = 'vol_';
/** Whether an id was invented at emit time. */
export function isVolatileMessageId(id) {
    return id.startsWith(VOLATILE_MESSAGE_ID_PREFIX);
}
//# sourceMappingURL=messageKinds.js.map