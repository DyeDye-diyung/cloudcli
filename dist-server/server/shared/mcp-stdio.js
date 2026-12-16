/**
 * Minimal MCP stdio server shared by CloudCLI's managed MCP bridges
 * (`cloudcli-browser`, `cloudcli-scheduled-tasks`).
 *
 * The bridges are plain JSON-RPC over newline-delimited stdio — NOT the LSP
 * `Content-Length` framing — and they all implement the same three methods
 * (`initialize`, `tools/list`, `tools/call`) before forwarding the actual work
 * to an HTTP endpoint on the CloudCLI server. Keeping the transport here means
 * a bridge file only declares its tools and their handler.
 *
 * Consumers: server/modules/browser-use/browser-use-mcp.ts and
 * server/modules/scheduled-jobs/scheduled-jobs-mcp.ts.
 */
/** A tool result carrying plain text. */
export function mcpText(text) {
    return { content: [{ type: 'text', text }] };
}
/** A tool result carrying pretty-printed JSON, which is what agents parse. */
export function mcpJson(value) {
    return mcpText(JSON.stringify(value, null, 2));
}
/** Reads a required, non-empty string tool argument. */
export function readMcpString(value, name) {
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`${name} is required.`);
    }
    return value.trim();
}
/** Reads an optional non-empty string tool argument. */
export function readMcpOptionalString(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
/** Reads an optional finite number tool argument. */
export function readMcpNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
/**
 * Serves one MCP bridge over stdio until the parent closes the pipe.
 *
 * `callTool` receives validated-by-contract arguments and either returns a
 * result or throws; a thrown error becomes a JSON-RPC error response so the
 * engine can show the message to the agent instead of hanging.
 */
export function serveMcpStdio(options) {
    const { serverName, serverVersion = '1.0.0', tools, callTool } = options;
    const handleMessage = async (message) => {
        if (message.method === 'initialize') {
            return {
                protocolVersion: '2024-11-05',
                capabilities: { tools: {} },
                serverInfo: { name: serverName, version: serverVersion },
            };
        }
        if (message.method === 'tools/list') {
            return { tools };
        }
        if (message.method === 'tools/call') {
            const params = message.params || {};
            const name = readMcpString(params.name, 'name');
            const args = (params.arguments && typeof params.arguments === 'object'
                ? params.arguments
                : {});
            return callTool(name, args);
        }
        if (message.method.startsWith('notifications/')) {
            return undefined;
        }
        throw new Error(`Unsupported method: ${message.method}`);
    };
    const writeMessage = (message) => {
        process.stdout.write(`${JSON.stringify(message)}\n`);
    };
    const sendResult = (id, result) => {
        if (id === undefined) {
            return;
        }
        writeMessage({ jsonrpc: '2.0', id, result });
    };
    const sendError = (id, error) => {
        if (id === undefined) {
            return;
        }
        writeMessage({
            jsonrpc: '2.0',
            id,
            error: {
                code: -32000,
                message: error instanceof Error ? error.message : String(error),
            },
        });
    };
    let buffer = '';
    process.stdin.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let newlineIndex;
        while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
            const rawMessage = buffer.slice(0, newlineIndex).trim();
            buffer = buffer.slice(newlineIndex + 1);
            if (!rawMessage) {
                continue;
            }
            void (async () => {
                let request;
                try {
                    request = JSON.parse(rawMessage);
                }
                catch (error) {
                    sendError(null, error);
                    return;
                }
                try {
                    const result = await handleMessage(request);
                    sendResult(request.id, result);
                }
                catch (error) {
                    sendError(request.id, error);
                }
            })();
        }
    });
}
//# sourceMappingURL=mcp-stdio.js.map