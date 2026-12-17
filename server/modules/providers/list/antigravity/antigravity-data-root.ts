/**
 * Antigravity Data Root
 *
 * Single source of truth for every Antigravity CLI (agy) filesystem location.
 * The auth, models, sessions, and session-synchronizer providers plus the
 * sessions watcher all resolve their paths here, so the
 * `CLOUDCLI_ANTIGRAVITY_DATA_DIR` override (used by tests and sandboxed
 * setups) applies uniformly — a watcher on the override root never fires
 * events that a synchronizer then reads from the default root.
 *
 * @module antigravity-data-root
 */

import os from 'node:os';
import path from 'node:path';

/**
 * Resolves the Antigravity CLI data root (`~/.gemini/antigravity-cli` by
 * default). `CLOUDCLI_ANTIGRAVITY_DATA_DIR` overrides it so tests can point
 * file lookups at an isolated fixture tree instead of the real home directory.
 * Consumed by the auth, models, sessions, and session-synchronizer providers
 * (via this module) and by the sessions watcher (via the module barrel).
 */
export function getAntigravityDataRoot(): string {
  return process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR
    ?? path.join(os.homedir(), '.gemini', 'antigravity-cli');
}

/** The runtime passes this Gemini-relative directory to agy when starting ACP. */
/**
 * The retired managed directory: ACP sessions created before the runtime
 * switched to the user's own data directory wrote their conversations and
 * summaries here. Kept on the read paths (history, brain roots, token
 * usage) so that history stays readable; new sessions never write here.
 */
export const ACP_APP_DATA_DIR_NAME = 'cloudcli-acp';

/**
 * ACP settings, transcript lookups, and token snapshots share the same root.
 * Used by the Antigravity runtime, session manager, session synchronizer
 * (its secondary summaries database) and brain path helpers.
 *
 * Retired write location: new sessions never write here, but history reads
 * keep working. The `CLOUDCLI_ANTIGRAVITY_DATA_DIR` override moves it under
 * the override root like every other location in this module, so sandboxed
 * setups and the sessions watcher never touch the real home's retired tree;
 * without the override the historical home path stands unchanged.
 */
export function getAntigravityAcpDataRoot(): string {
  const override = process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR?.trim();
  return override
    ? path.join(override, ACP_APP_DATA_DIR_NAME)
    : path.join(os.homedir(), '.gemini', ACP_APP_DATA_DIR_NAME);
}

/**
 * Resolves the conversation summaries SQLite database that agy maintains for
 * session indexing. Consumed by the session synchronizer (reads rows) and by
 * the sessions watcher (matches the file name it listens for).
 */
export function getAntigravitySummariesDbPath(): string {
  return path.join(getAntigravityDataRoot(), 'conversation_summaries.db');
}

/**
 * Resolves the `settings.json` file where agy persists the user's default
 * model. Consumed by the models provider's default-model fallback.
 */
export function getAntigravitySettingsPath(): string {
  return path.join(getAntigravityDataRoot(), 'settings.json');
}

/**
 * Resolves the `antigravity-unified-session` marker file that unified-login
 * `agy` builds create under `~/.gemini/antigravity-unified-session` to disable
 * fallback to legacy `antigravity` credentials (`legacy_fallback_disabled`).
 * When `CLOUDCLI_ANTIGRAVITY_DATA_DIR` is set, lookup stays inside the
 * override directory so unit tests never read the host home directory.
 * Consumed by `antigravity-auth.provider.ts`.
 */
export function getAntigravityUnifiedSessionFlagPath(): string {
  const override = process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR?.trim();
  return override
    ? path.join(override, 'antigravity-unified-session')
    : path.join(os.homedir(), '.gemini', 'antigravity-unified-session');
}

/**
 * Resolves the unified OAuth token file (`antigravity-unified-oauth-token`)
 * written when current unified-login `agy` builds use file-based token storage.
 * Consumed by `antigravity-auth.provider.ts`.
 */
export function getAntigravityUnifiedOauthTokenPath(): string {
  return path.join(getAntigravityDataRoot(), 'antigravity-unified-oauth-token');
}

/**
 * Resolves the legacy OAuth token file (`antigravity-oauth-token`) written by
 * pre-unified `agy` builds in file-based token mode. Consumed by
 * `antigravity-auth.provider.ts`.
 */
export function getAntigravityOauthTokenPath(): string {
  return path.join(getAntigravityDataRoot(), 'antigravity-oauth-token');
}

/**
 * Returns the brain directory roots whose contents the File Tree module may
 * read on the user's behalf: the print and ACP roots' `brain` directories plus
 * the pre-1.1 legacy `~/.gemini/antigravity/brain` tree kept for old
 * installations. Consumed by the File Tree composition root, which injects
 * them as the read-only allowlist for external plan documents that Antigravity
 * links to from chat messages.
 */
export function getAntigravityBrainRoots(): string[] {
  return [
    path.join(getAntigravityDataRoot(), 'brain'),
    path.join(getAntigravityAcpDataRoot(), 'brain'),
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
  ];
}

/**
 * Returns transcript.jsonl candidates for one session, newest layout first:
 * the print and ACP brain directories, then the pre-1.1 legacy
 * `~/.gemini/antigravity` tree kept for old installations. Consumed by the
 * sessions provider's history loader. `safeSessionId` must already be
 * sanitized with `sanitizeLeafDirectoryName`.
 */
export function getAntigravityTranscriptCandidates(safeSessionId: string): string[] {
  return [
    path.join(getAntigravityDataRoot(), 'brain', safeSessionId, '.system_generated', 'logs', 'transcript.jsonl'),
    // The ACP runtime's sessions live under the managed data directory.
    path.join(getAntigravityAcpDataRoot(), 'brain', safeSessionId, '.system_generated', 'logs', 'transcript.jsonl'),
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain', safeSessionId, '.system_generated', 'logs', 'transcript.jsonl'),
  ];
}

/**
 * Returns `conversations/<id>.db` candidates for one session, newest layout
 * first. When `CLOUDCLI_ANTIGRAVITY_DATA_DIR` is set, lookup stays inside the
 * override tree instead of leaking into the host's legacy home directory.
 * Consumed by `antigravity-context-window.ts` to read the engine's recorded
 * `max_context_tokens`. `safeSessionId` must already be sanitized with
 * `sanitizeLeafDirectoryName`.
 */
export function getAntigravityConversationDbCandidates(safeSessionId: string): string[] {
  const candidates = [
    path.join(getAntigravityDataRoot(), 'conversations', `${safeSessionId}.db`),
    path.join(getAntigravityAcpDataRoot(), 'conversations', `${safeSessionId}.db`),
  ];
  if (!process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR?.trim()) {
    candidates.push(path.join(os.homedir(), '.gemini', 'antigravity', 'conversations', `${safeSessionId}.db`));
  }
  return candidates;
}
