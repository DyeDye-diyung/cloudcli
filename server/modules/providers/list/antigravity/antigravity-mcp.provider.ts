/**
 * Antigravity MCP Provider
 *
 * Implements MCP configuration management for the Antigravity CLI.
 * Adapts to `mcp_config.json` (`{"mcpServers": { ... }}`) for project and user scopes.
 *
 * @module antigravity-mcp.provider
 */

import os from 'node:os';
import path from 'node:path';

import { McpProvider } from '@/modules/providers/shared/mcp/mcp.provider.js';
import type { McpScope, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import {
  AppError,
  readJsonConfig,
  readObjectRecord,
  readOptionalString,
  readStringArray,
  readStringRecord,
  writeJsonConfig,
} from '@/shared/utils.js';

/**
 * Reads server records from `{"mcpServers": { ... }}` envelope.
 */
const readServerRecords = (config: Record<string, unknown>): Record<string, unknown> => (
  readObjectRecord(config.mcpServers) ?? readObjectRecord(config.mcp_servers) ?? {}
);

/** Resolves the project-level MCP configuration file read by agy in the worktree. */
const projectConfigPath = (workspacePath: string): string => (
  path.join(workspacePath, '.agents', 'mcp_config.json')
);

/**
 * Resolves the user-level global MCP config file path. agy 1.1+ keeps its
 * global MCP config in `~/.gemini/config/mcp_config.json`; the previous
 * `~/.gemini/antigravity/` location only exists on old installations and is
 * kept as a read-only fallback.
 */
const resolveUserConfigPath = (): string => (
  path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json')
);

/**
 * Resolves the legacy user-level MCP config location written by older agy
 * versions. Used only for reading; writes always go to the current path.
 */
const resolveLegacyUserConfigPath = (): string => (
  path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json')
);

export class AntigravityMcpProvider extends McpProvider {
  constructor() {
    super('antigravity', {
      scopes: ['user', 'project'],
      transports: ['stdio', 'http'],
      supportsWorkingDirectory: true,
      supportsEnvVarIndirection: false,
    });
  }

  /**
   * Reads MCP servers for the given scope from Antigravity config files.
   */
  protected async readScopedServers(
    scope: McpScope,
    workspacePath: string,
  ): Promise<Record<string, unknown>> {
    if (scope === 'project') {
      return readServerRecords(await readJsonConfig(projectConfigPath(workspacePath)));
    }

    // User scope. `readJsonConfig` resolves a missing file to `{}` instead of
    // throwing, so fall back to the legacy location when the current one yields
    // no servers rather than via a catch.
    const currentServers = readServerRecords(await readJsonConfig(resolveUserConfigPath()));
    if (Object.keys(currentServers).length > 0) {
      return currentServers;
    }

    return readServerRecords(await readJsonConfig(resolveLegacyUserConfigPath()));
  }

  /**
   * Writes MCP servers for the given scope, preserving existing top-level keys.
   */
  protected async writeScopedServers(
    scope: McpScope,
    workspacePath: string,
    servers: Record<string, unknown>,
  ): Promise<void> {
    const configPath = scope === 'project'
      ? projectConfigPath(workspacePath)
      : resolveUserConfigPath();
    if (scope === 'project') this.assertPathSecurity(configPath, workspacePath);
    const config = await readJsonConfig(configPath);
    delete config.mcp_servers;
    config.mcpServers = servers;
    await writeJsonConfig(configPath, config);
  }

  /**
   * Builds Antigravity MCP server configuration from normalized input, preserving
   * unmanaged native policy fields (`timeoutSeconds`, `disabled`, etc.).
   */
  protected buildServerConfig(
    input: UpsertProviderMcpServerInput,
    previousConfig?: unknown,
  ): Record<string, unknown> {
    const config = { ...readObjectRecord(previousConfig) };
    if (input.transport === 'stdio') {
      if (!input.command?.trim()) {
        throw new AppError('command is required for stdio MCP servers.', {
          code: 'MCP_COMMAND_REQUIRED',
          statusCode: 400,
        });
      }

      delete config.serverUrl;
      delete config.url;
      delete config.headers;
      delete config.transport;
      return {
        ...config,
        command: input.command,
        args: input.args ?? config.args ?? [],
        env: input.env ?? config.env ?? {},
        cwd: input.cwd ?? config.cwd,
      };
    }

    if (input.transport === 'http') {
      if (!input.url?.trim()) {
        throw new AppError(`url is required for ${input.transport} MCP servers.`, {
          code: 'MCP_URL_REQUIRED',
          statusCode: 400,
        });
      }

      delete config.command;
      delete config.args;
      delete config.cwd;
      delete config.url;
      delete config.transport;
      return {
        ...config,
        serverUrl: input.url,
        headers: input.headers ?? config.headers ?? {},
      };
    }

    throw new AppError(`Unsupported transport type: ${input.transport}`, {
      code: 'MCP_TRANSPORT_UNSUPPORTED',
      statusCode: 400,
    });
  }

  /**
   * Normalizes Antigravity server config to standard ProviderMcpServer format.
   */
  protected normalizeServerConfig(
    scope: McpScope,
    name: string,
    rawConfig: unknown,
  ): ProviderMcpServer | null {
    if (!rawConfig || typeof rawConfig !== 'object') {
      return null;
    }

    const config = rawConfig as Record<string, unknown>;

    // Handle stdio configuration
    if (typeof config.command === 'string') {
      const command = config.command.trim();
      if (!command) {
        return null;
      }

      return {
        provider: 'antigravity',
        name,
        scope,
        transport: 'stdio',
        command,
        args: readStringArray(config.args),
        env: readStringRecord(config.env),
        cwd: readOptionalString(config.cwd),
      };
    }

    const endpoint = readOptionalString(config.serverUrl) ?? readOptionalString(config.url);
    if (endpoint) {
      const url = endpoint.trim();
      if (!url) {
        return null;
      }

      const transport = (typeof config.transport === 'string' && config.transport === 'sse')
        ? 'sse'
        : 'http';

      return {
        provider: 'antigravity',
        name,
        scope,
        transport,
        url,
        headers: readStringRecord(config.headers),
      };
    }

    return null;
  }
}
