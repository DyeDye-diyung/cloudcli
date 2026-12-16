import os from 'node:os';
import path from 'node:path';
import { SkillsProvider } from '../../../../modules/providers/shared/skills/skills.provider.js';
import { addUniqueProviderSkillSource, findTopmostGitRoot, } from '../../../../shared/utils.js';
const OPENCODE_PROJECT_SKILL_DIRS = [
    ['.opencode', 'skills'],
    ['.claude', 'skills'],
    ['.agents', 'skills'],
];
const OPENCODE_USER_SKILL_DIRS = [
    ['.config', 'opencode', 'skills'],
    ['.claude', 'skills'],
    ['.agents', 'skills'],
];
export class OpenCodeSkillsProvider extends SkillsProvider {
    constructor() {
        super('opencode');
    }
    async getSkillSources(workspacePath) {
        const sources = [];
        const seenRootDirs = new Set();
        const repoRoot = await findTopmostGitRoot(workspacePath);
        for (const projectRoot of this.getProjectSearchRoots(workspacePath, repoRoot)) {
            for (const skillDir of OPENCODE_PROJECT_SKILL_DIRS) {
                // OpenCode intentionally reads Claude and Agents skill folders so users
                // can reuse the same skill libraries across compatible coding agents.
                addUniqueProviderSkillSource(sources, seenRootDirs, {
                    scope: 'project',
                    rootDir: path.join(projectRoot, ...skillDir),
                    commandPrefix: '/',
                });
            }
        }
        for (const skillDir of OPENCODE_USER_SKILL_DIRS) {
            addUniqueProviderSkillSource(sources, seenRootDirs, {
                scope: 'user',
                rootDir: path.join(os.homedir(), ...skillDir),
                commandPrefix: '/',
            });
        }
        return sources;
    }
    /**
     * Managed uploads target OpenCode's own canonical user skill directory —
     * the first user-scope directory this provider's discovery reads — so the
     * CLI picks installed skills up directly.
     */
    async getGlobalSkillSource() {
        return {
            scope: 'user',
            rootDir: path.join(os.homedir(), ...OPENCODE_USER_SKILL_DIRS[0]),
            commandPrefix: '/',
        };
    }
    getProjectSearchRoots(workspacePath, repoRoot) {
        const roots = [];
        const normalizedWorkspacePath = path.resolve(workspacePath);
        const normalizedRepoRoot = repoRoot ? path.resolve(repoRoot) : null;
        let currentPath = normalizedWorkspacePath;
        while (true) {
            roots.push(currentPath);
            if (!normalizedRepoRoot || currentPath === normalizedRepoRoot) {
                break;
            }
            const parentPath = path.dirname(currentPath);
            if (parentPath === currentPath) {
                break;
            }
            currentPath = parentPath;
        }
        return roots;
    }
}
//# sourceMappingURL=opencode-skills.provider.js.map