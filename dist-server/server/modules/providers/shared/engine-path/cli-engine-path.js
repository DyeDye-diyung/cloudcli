/**
 * CLI Engine Path Resolver Factory
 *
 * One parameterized resolver for locating a provider's CLI engine binary:
 * environment overrides → PATH lookup (`which`/`where`) → platform install
 * locations, with module-level caching, TTL-bounded negative caching, and an
 * optional asynchronous version probe.
 *
 * Extracted from the twin `antigravity-engine-path` / `zcode-engine-path`
 * modules, whose resolution order, caching, and version probing were ~80%
 * identical; each provider now contributes only its data (env names, binary
 * name, platform paths, path-validity rule, probe shape).
 *
 * @module cli-engine-path
 */
import { spawnSync as nodeSpawnSync } from 'node:child_process';
import path from 'node:path';
import { DEFAULT_NEGATIVE_PROBE_TTL_MS } from '../installation/cli-installation-probe.js';
/**
 * Creates one provider's engine path resolver from its resolution data.
 *
 * Consumers: antigravity-engine-path and zcode-engine-path. Tests may inject
 * `spawnSync` to stub subprocesses and `now` to control the negative TTL;
 * production uses the defaults.
 */
export function createCliEnginePathResolver(config, dependencies = {}) {
    const spawnSync = dependencies.spawnSync ?? nodeSpawnSync;
    const now = dependencies.now ?? Date.now;
    /** Resolved engine path, cached for the process lifetime once found. */
    let cachedEnginePath = null;
    /** When the last failed resolution happened; `null` = no negative cache. */
    let negativeResolvedAt = null;
    let cachedVersion = null;
    let versionProbeScheduled = false;
    function accept(candidate) {
        const enginePath = config.toEnginePath ? config.toEnginePath(candidate) : candidate;
        return config.isValidPath(enginePath) ? path.resolve(enginePath) : null;
    }
    function resolveFromEnv() {
        for (const envVar of config.envVars) {
            const envPath = process.env[envVar]?.trim();
            const resolved = envPath ? accept(envPath) : null;
            if (resolved) {
                return resolved;
            }
        }
        return null;
    }
    function resolveFromWhich() {
        const whichCommand = process.platform === 'win32' ? 'where' : 'which';
        try {
            const result = spawnSync(whichCommand, [config.whichBinary], {
                encoding: 'utf8',
                timeout: 5000,
                windowsHide: true,
            });
            if (result.status !== 0) {
                return null;
            }
            // `where` lists every PATHEXT match (`opencode`, `opencode.cmd`, ...);
            // take the first one that validates rather than only the first line.
            for (const rawLine of (result.stdout ?? '').split(/\r?\n/)) {
                const line = rawLine.trim();
                const resolved = line ? accept(line) : null;
                if (resolved) {
                    return resolved;
                }
            }
        }
        catch {
            // PATH lookup unavailable or failed; fall through to platform paths.
        }
        return null;
    }
    function resolveFromPlatformPaths() {
        for (const candidate of config.platformCandidates[process.platform] ?? []) {
            const resolved = accept(candidate);
            if (resolved) {
                return resolved;
            }
        }
        return null;
    }
    function runVersionProbe(enginePath) {
        const probe = config.versionProbe;
        if (!probe || cachedVersion) {
            return;
        }
        for (const buildInvocation of probe.invocations) {
            try {
                const { command, args } = buildInvocation(enginePath);
                const result = spawnSync(command, args, { encoding: 'utf8', timeout: probe.timeoutMs, windowsHide: true });
                if (result.status !== 0) {
                    continue;
                }
                const detected = probe.parse(`${result.stdout ?? ''}${result.stderr ?? ''}`);
                if (detected) {
                    cachedVersion = detected;
                    if (config.expectedVersion && detected !== config.expectedVersion) {
                        console.warn(`${config.logTag} Version mismatch: expected ${config.expectedVersion}, detected ${detected}. `
                            + 'Protocol compatibility issues may occur.');
                    }
                    return;
                }
            }
            catch {
                // Probe failed - try the next invocation form.
            }
        }
    }
    /**
     * Warms the version cache off the request path (eager mode only): the first
     * successful resolve schedules the probe for the next tick instead of
     * blocking the caller for up to one probe timeout per invocation.
     */
    function scheduleVersionProbe(enginePath) {
        if (!config.versionProbe || !config.eagerVersionProbe || versionProbeScheduled || cachedVersion) {
            return;
        }
        versionProbeScheduled = true;
        setImmediate(() => runVersionProbe(enginePath));
    }
    function tryResolveEnginePath() {
        if (cachedEnginePath !== null) {
            return cachedEnginePath;
        }
        if (negativeResolvedAt !== null && now() - negativeResolvedAt < DEFAULT_NEGATIVE_PROBE_TTL_MS) {
            return null;
        }
        const resolved = resolveFromEnv() ?? resolveFromWhich() ?? resolveFromPlatformPaths();
        if (resolved) {
            cachedEnginePath = resolved;
            scheduleVersionProbe(resolved);
            return resolved;
        }
        negativeResolvedAt = now();
        return null;
    }
    function getEngineVersion() {
        const enginePath = tryResolveEnginePath();
        if (!enginePath) {
            return null;
        }
        // On-demand mode: probe synchronously once, exactly like the original
        // per-provider implementations did. Eager mode returns the warmed cache.
        if (!cachedVersion && config.versionProbe && !config.eagerVersionProbe) {
            runVersionProbe(enginePath);
        }
        return cachedVersion;
    }
    function clearEnginePathCache() {
        cachedEnginePath = null;
        negativeResolvedAt = null;
        cachedVersion = null;
        versionProbeScheduled = false;
    }
    return {
        tryResolveEnginePath,
        getEngineVersion,
        clearEnginePathCache,
    };
}
//# sourceMappingURL=cli-engine-path.js.map