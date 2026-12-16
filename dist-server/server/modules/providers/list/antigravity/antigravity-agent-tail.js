import fs from 'node:fs';
import { sanitizeLeafDirectoryName } from '../../../../shared/utils.js';
import { getAntigravityTranscriptCandidates } from './antigravity-data-root.js';
const DEFAULT_INTERVAL_MS = 2_000;
/** A step's identity plus whatever can still change on it (a tool call gains its result). */
const fingerprint = (message) => JSON.stringify([
    message.content ?? null, message.toolResult?.content ?? null, message.toolResult?.isError ?? null,
]);
/**
 * Follows the transcripts of running Antigravity agents and emits their new
 * steps while they work.
 *
 * `agy` streams only the parent's events; an agent's own work is written to
 * its transcript on disk (brain directory, by conversation id). Re-reading that
 * transcript the way history does keeps live and refreshed cards identical:
 * the same rows with the same ids, so a step is sent when it first appears and
 * again only if it changed (its result arrived).
 *
 * Consumer: the Antigravity runtime, one tail per run.
 */
export function createAgentTranscriptTail(options) {
    const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    const followed = new Map();
    const rejected = new Set();
    async function poll(conversationId, entry) {
        if (entry.reading) {
            return entry.reading;
        }
        entry.reading = (async () => {
            try {
                const timeline = await options.readTimeline(conversationId);
                for (const message of timeline) {
                    // The agent's prompt is the card's task, and run bookkeeping is not a step.
                    if (message.kind === 'text' ? message.role === 'user' : message.kind !== 'tool_use' && message.kind !== 'thinking') {
                        continue;
                    }
                    const print = fingerprint(message);
                    if (entry.sent.get(message.id) === print) {
                        continue;
                    }
                    entry.sent.set(message.id, print);
                    options.emit({ ...message, parentToolUseId: entry.toolUseId });
                }
            }
            catch (error) {
                console.warn(`[AntigravityAgentTail] Could not read the transcript of agent ${conversationId}:`, error);
            }
            finally {
                entry.reading = null;
            }
        })();
        return entry.reading;
    }
    function watch(conversationId, entry) {
        try {
            const safeId = sanitizeLeafDirectoryName(conversationId, 'antigravity session id');
            const transcriptPath = getAntigravityTranscriptCandidates(safeId).find((candidate) => fs.existsSync(candidate));
            if (transcriptPath) {
                entry.watcher = fs.watch(transcriptPath, () => { void poll(conversationId, entry); });
                entry.watcher.on('error', () => entry.watcher?.close());
            }
        }
        catch {
            // The poll alone still follows the agent; a missing watcher costs only latency.
        }
    }
    return {
        /** Starts following an agent; its steps go to the card named by `toolUseId`. */
        follow(conversationId, toolUseId) {
            if (followed.has(conversationId) || rejected.has(conversationId)) {
                return;
            }
            try {
                sanitizeLeafDirectoryName(conversationId, 'antigravity session id');
            }
            catch (error) {
                // An id that names no transcript directory never will; say so once.
                rejected.add(conversationId);
                console.warn(`[AntigravityAgentTail] Not following agent "${conversationId}": ${error instanceof Error ? error.message : String(error)}`);
                return;
            }
            const entry = { toolUseId, sent: new Map(), timer: null, watcher: null, reading: null };
            followed.set(conversationId, entry);
            entry.timer = setInterval(() => { void poll(conversationId, entry); }, intervalMs);
            entry.timer.unref?.();
            watch(conversationId, entry);
            void poll(conversationId, entry);
        },
        /** Ends the follow after one last read, so the agent's final steps are not lost. */
        async stop(conversationId) {
            const entry = followed.get(conversationId);
            if (!entry) {
                return;
            }
            if (entry.timer)
                clearInterval(entry.timer);
            entry.watcher?.close();
            followed.delete(conversationId);
            await entry.reading;
            entry.reading = null;
            await poll(conversationId, entry);
        },
        async stopAll() {
            await Promise.all([...followed.keys()].map((conversationId) => this.stop(conversationId)));
        },
    };
}
//# sourceMappingURL=antigravity-agent-tail.js.map