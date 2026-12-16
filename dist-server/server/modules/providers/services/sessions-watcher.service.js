import path from 'node:path';
import { promises as fsPromises } from 'node:fs';
import chokidar from 'chokidar';
import { providerRegistry } from '../../../modules/providers/provider.registry.js';
import { sessionSynchronizerService } from '../../../modules/providers/services/session-synchronizer.service.js';
import { broadcastSessionRemoved, broadcastSessionUpsertedBatch, } from '../../../modules/websocket/index.js';
const IGNORED_DIRECTORY_NAMES = new Set(['node_modules', '.git', 'dist', 'build', 'subagents', 'tool-results']);
/** Creates the path filter used by provider watchers and their integration tests. */
export function createWatcherIgnoredMatcher(rootPath) {
    return (filePath) => {
        const relativePath = path.relative(rootPath, filePath);
        if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath))
            return false;
        const segments = relativePath.split(path.sep);
        const basename = segments[segments.length - 1];
        return basename === '.DS_Store' || basename.endsWith('.tmp') || basename.endsWith('.swp')
            || segments.some((segment) => IGNORED_DIRECTORY_NAMES.has(segment));
    };
}
const PROJECTS_UPDATE_DEBOUNCE_MS = 500;
const PROJECTS_UPDATE_MAX_WAIT_MS = 2_000;
const watchers = [];
let pendingWatcherUpdate = null;
let pendingWatcherUpdateStartedAt = null;
let pendingWatcherFlushTimer = null;
let watcherRefreshInFlight = false;
let watcherRescheduleAfterRefresh = false;
/**
 * Consumed by this watcher's debounce queue and its focused service test to
 * preserve the latest lifecycle fact for every CloudCLI app session id.
 */
export function applySessionLifecycleDeltaToQueue(updatedSessionIds, removedSessionIds, updatedSessionId, newlyRemovedSessionIds) {
    for (const sessionId of newlyRemovedSessionIds) {
        updatedSessionIds.delete(sessionId);
        removedSessionIds.add(sessionId);
    }
    if (updatedSessionId) {
        removedSessionIds.delete(updatedSessionId);
        updatedSessionIds.add(updatedSessionId);
    }
}
/**
 * Handles file watcher updates and triggers provider file-level synchronization.
 */
async function onUpdate(eventType, filePath, provider, watchTarget) {
    if (!watchTarget.isTargetFile(filePath)) {
        return;
    }
    try {
        const result = await sessionSynchronizerService.synchronizeProviderFile(provider, filePath);
        if (!result.indexed && result.removedSessionIds.length === 0) {
            return;
        }
        console.log(`Session synchronization triggered by ${eventType} event for provider "${provider}"`, {
            filePath,
            sessionId: result.sessionId,
        });
        queuePendingWatcherUpdate(eventType, provider, result.sessionId, result.removedSessionIds);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Session watcher sync failed for provider "${provider}"`, {
            eventType,
            filePath,
            error: message,
        });
    }
}
function clearPendingWatcherFlushTimer() {
    if (pendingWatcherFlushTimer) {
        clearTimeout(pendingWatcherFlushTimer);
        pendingWatcherFlushTimer = null;
    }
}
function schedulePendingWatcherFlush() {
    if (!pendingWatcherUpdate) {
        return;
    }
    const now = Date.now();
    if (pendingWatcherUpdateStartedAt === null) {
        pendingWatcherUpdateStartedAt = now;
    }
    const elapsed = now - pendingWatcherUpdateStartedAt;
    const remainingMaxWait = Math.max(0, PROJECTS_UPDATE_MAX_WAIT_MS - elapsed);
    const delay = Math.min(PROJECTS_UPDATE_DEBOUNCE_MS, remainingMaxWait);
    clearPendingWatcherFlushTimer();
    pendingWatcherFlushTimer = setTimeout(() => {
        void flushPendingWatcherUpdate();
    }, delay);
}
function queuePendingWatcherUpdate(eventType, provider, updatedSessionId, removedSessionIds = []) {
    if (!pendingWatcherUpdate) {
        pendingWatcherUpdate = {
            providers: new Set(),
            changeTypes: new Set(),
            updatedSessionIds: new Set(),
            removedSessionIds: new Set(),
        };
    }
    pendingWatcherUpdate.providers.add(provider);
    pendingWatcherUpdate.changeTypes.add(eventType);
    applySessionLifecycleDeltaToQueue(pendingWatcherUpdate.updatedSessionIds, pendingWatcherUpdate.removedSessionIds, updatedSessionId, removedSessionIds);
    schedulePendingWatcherFlush();
}
async function flushPendingWatcherUpdate() {
    clearPendingWatcherFlushTimer();
    if (!pendingWatcherUpdate) {
        return;
    }
    if (watcherRefreshInFlight) {
        watcherRescheduleAfterRefresh = true;
        return;
    }
    const queuedUpdate = pendingWatcherUpdate;
    pendingWatcherUpdate = null;
    pendingWatcherUpdateStartedAt = null;
    watcherRefreshInFlight = true;
    try {
        // Per-session deltas instead of full project snapshots: an upsert of one
        // session can never clobber unrelated client state, so the frontend needs
        // no "suppress updates while a run is active" protection logic.
        await broadcastSessionUpsertedBatch(queuedUpdate.updatedSessionIds);
        broadcastSessionRemoved([...queuedUpdate.removedSessionIds]);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Session watcher refresh failed while broadcasting session_upserted', { error: message });
    }
    finally {
        watcherRefreshInFlight = false;
        if (pendingWatcherUpdate || watcherRescheduleAfterRefresh) {
            watcherRescheduleAfterRefresh = false;
            schedulePendingWatcherFlush();
        }
    }
}
/**
 * Starts provider filesystem watchers and performs initial DB synchronization.
 *
 * Watch roots and file routing come from each provider's own
 * `getSessionWatchTarget` declaration — the watcher holds no per-provider
 * path knowledge of its own.
 */
export async function initializeSessionsWatcher() {
    console.log('Setting up session watchers');
    const initialSync = await sessionSynchronizerService.synchronizeSessions();
    console.log('Initial session synchronization complete', {
        processedByProvider: initialSync.processedByProvider,
        prunedOrphans: initialSync.prunedOrphans,
        failures: initialSync.failures,
    });
    for (const provider of providerRegistry.listProviders()) {
        const watchTarget = provider.sessionSynchronizer.getSessionWatchTarget();
        const { rootPath } = watchTarget;
        // Extra roots hold the same artifacts under another data root (the
        // antigravity ACP managed directory) and get the identical watcher.
        const roots = [rootPath, ...(watchTarget.extraRootPaths ?? [])];
        for (const watchedRoot of roots) {
            try {
                await fsPromises.mkdir(watchedRoot, { recursive: true });
                const watcher = chokidar.watch(watchedRoot, {
                    ignored: createWatcherIgnoredMatcher(watchedRoot),
                    persistent: true,
                    ignoreInitial: true,
                    followSymlinks: false,
                    depth: 6,
                    usePolling: true,
                    interval: 6_000,
                    binaryInterval: 6_000,
                });
                watcher
                    .on('add', (filePath) => {
                    void onUpdate('add', filePath, provider.id, watchTarget);
                })
                    .on('change', (filePath) => {
                    void onUpdate('change', filePath, provider.id, watchTarget);
                })
                    .on('error', (error) => {
                    const message = error instanceof Error ? error.message : String(error);
                    console.error(`Session watcher error for provider "${provider.id}"`, { error: message });
                });
                watchers.push(watcher);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                console.error(`Failed to initialize session watcher for provider "${provider.id}"`, {
                    rootPath: watchedRoot,
                    error: message,
                });
            }
        }
    }
}
/**
 * Stops all active provider session watchers.
 */
export async function closeSessionsWatcher() {
    clearPendingWatcherFlushTimer();
    await Promise.all(watchers.map(async (watcher) => {
        try {
            await watcher.close();
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.error('Failed to close session watcher', { error: message });
        }
    }));
    watchers.length = 0;
    pendingWatcherUpdate = null;
    pendingWatcherUpdateStartedAt = null;
    watcherRefreshInFlight = false;
    watcherRescheduleAfterRefresh = false;
}
//# sourceMappingURL=sessions-watcher.service.js.map