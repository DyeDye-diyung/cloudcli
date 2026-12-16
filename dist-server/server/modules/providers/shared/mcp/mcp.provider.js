import path from 'node:path';
import { AppError, validatePathSecurity } from '../../../../shared/utils.js';
const resolveWorkspacePath = (workspacePath) => path.resolve(workspacePath ?? process.cwd());
const normalizeServerName = (name) => {
    const normalized = name.trim();
    if (!normalized) {
        throw new AppError('MCP server name is required.', {
            code: 'MCP_SERVER_NAME_REQUIRED',
            statusCode: 400,
        });
    }
    return normalized;
};
/**
 * Shared MCP provider for provider-specific config readers/writers.
 */
export class McpProvider {
    provider;
    /**
     * What this provider's config format supports, declared by the subclass.
     * It is what the frontend renders the server form from, so a format that
     * grows a field announces it here instead of the form growing a branch on
     * the provider's name.
     */
    capabilities;
    supportedScopes;
    supportedTransports;
    /**
     * Validates that a configuration file path resides strictly inside its root directory,
     * protecting all providers against directory traversal attacks.
     */
    assertPathSecurity(targetPath, rootPath) {
        validatePathSecurity(targetPath, rootPath);
    }
    constructor(provider, capabilities) {
        this.provider = provider;
        this.capabilities = capabilities;
        this.supportedScopes = capabilities.scopes;
        this.supportedTransports = capabilities.transports;
    }
    async listServers(options) {
        const grouped = {
            user: [],
            local: [],
            project: [],
        };
        for (const scope of this.supportedScopes) {
            grouped[scope] = await this.listServersForScope(scope, options);
        }
        return grouped;
    }
    async listServersForScope(scope, options) {
        if (!this.supportedScopes.includes(scope)) {
            return [];
        }
        const workspacePath = resolveWorkspacePath(options?.workspacePath);
        const scopedServers = await this.readScopedServers(scope, workspacePath);
        return Object.entries(scopedServers)
            .map(([name, rawConfig]) => this.normalizeServerConfig(scope, name, rawConfig))
            .filter((entry) => entry !== null);
    }
    async upsertServer(input) {
        const scope = input.scope ?? 'project';
        this.assertScopeAndTransport(scope, input.transport);
        const workspacePath = resolveWorkspacePath(input.workspacePath);
        const normalizedName = normalizeServerName(input.name);
        const scopedServers = await this.readScopedServers(scope, workspacePath);
        scopedServers[normalizedName] = this.buildServerConfig(input, Object.hasOwn(scopedServers, normalizedName) ? scopedServers[normalizedName] : undefined);
        await this.writeScopedServers(scope, workspacePath, scopedServers);
        return {
            provider: this.provider,
            name: normalizedName,
            scope,
            transport: input.transport,
            command: input.command,
            args: input.args,
            env: input.env,
            cwd: input.cwd,
            url: input.url,
            headers: input.headers,
            envVars: input.envVars,
            bearerTokenEnvVar: input.bearerTokenEnvVar,
            envHttpHeaders: input.envHttpHeaders,
        };
    }
    async removeServer(input) {
        const scope = input.scope ?? 'project';
        this.assertScope(scope);
        const workspacePath = resolveWorkspacePath(input.workspacePath);
        const normalizedName = normalizeServerName(input.name);
        const scopedServers = await this.readScopedServers(scope, workspacePath);
        const removed = Object.prototype.hasOwnProperty.call(scopedServers, normalizedName);
        if (removed) {
            delete scopedServers[normalizedName];
            await this.writeScopedServers(scope, workspacePath, scopedServers);
        }
        return { removed, provider: this.provider, name: normalizedName, scope };
    }
    assertScope(scope) {
        if (!this.supportedScopes.includes(scope)) {
            throw new AppError(`Provider "${this.provider}" does not support "${scope}" MCP scope.`, {
                code: 'MCP_SCOPE_NOT_SUPPORTED',
                statusCode: 400,
            });
        }
    }
    assertScopeAndTransport(scope, transport) {
        this.assertScope(scope);
        if (!this.supportedTransports.includes(transport)) {
            throw new AppError(`Provider "${this.provider}" does not support "${transport}" MCP transport.`, {
                code: 'MCP_TRANSPORT_NOT_SUPPORTED',
                statusCode: 400,
            });
        }
    }
}
//# sourceMappingURL=mcp.provider.js.map