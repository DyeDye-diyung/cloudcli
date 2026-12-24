import assert from 'node:assert/strict';
import test from 'node:test';

import {
  hasInjectedSessionBotMcp,
  isAutoApprovedManagedMcpTool,
  isManagedSessionBotMcpServer,
  isMcpToolName,
  normalizeMcpToolResult,
} from '@/shared/utils.js';

test('normalizeMcpToolResult unwraps Codex CallToolResult with structuredContent and lifts nested isError', () => {
  const proposal = {
    status: 'proposed',
    botId: 'bot-release',
    botName: '发布检查',
    soulPrompt: 'Codex L0',
    summary: '• Codex 提案',
    suggestedGoals: ['核对发布'],
    suggestedWakeupNote: '',
  };

  const unwrapped = normalizeMcpToolResult({
    content: [{ type: 'text', text: JSON.stringify(proposal) }],
    structuredContent: proposal,
  });

  assert.equal(unwrapped.isError, false);
  assert.equal(unwrapped.content, JSON.stringify(proposal));
  assert.deepEqual(unwrapped.toolUseResult, proposal);

  // Nested isError inside an MCP envelope must surface even when the outer transport reported isError=false.
  const nestedErr = normalizeMcpToolResult(
    JSON.stringify({
      isError: true,
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: 'Bot working_state_json exceeds 2048 bytes (2220 bytes).',
          code: 'BOT_WORKING_STATE_TOO_LARGE',
        }),
      }],
    }),
    { isError: false },
  );

  assert.equal(nestedErr.isError, true);
  assert.equal(
    nestedErr.content,
    JSON.stringify({
      error: 'Bot working_state_json exceeds 2048 bytes (2220 bytes).',
      code: 'BOT_WORKING_STATE_TOO_LARGE',
    }),
  );
  assert.deepEqual(nestedErr.toolUseResult, {
    error: 'Bot working_state_json exceeds 2048 bytes (2220 bytes).',
    code: 'BOT_WORKING_STATE_TOO_LARGE',
  });
});

test('normalizeMcpToolResult preserves non-text blocks and unsafe JSON number precision losslessly', () => {
  const withImage = {
    content: [
      { type: 'text', text: 'kept' },
      { type: 'image', uri: 'file:///tmp/inline-abc.png' },
    ],
  };
  const imageResult = normalizeMcpToolResult(withImage);
  assert.equal(imageResult.isError, false);
  assert.equal(imageResult.content, JSON.stringify(withImage));

  const unsafeInt = {
    content: [{ type: 'text', text: '{"id":9007199254740993}' }],
    structured_content: { id: 9007199254740992 },
  };
  const unsafeResult = normalizeMcpToolResult(unsafeInt);
  assert.equal(unsafeResult.content, JSON.stringify(unsafeInt));
  assert.deepEqual(unsafeResult.toolUseResult, { id: 9007199254740992 });
});

test('normalizeMcpToolResult unwraps flat MCP text arrays and is idempotent', () => {
  const flat = JSON.stringify([
    { type: 'text', text: 'line one' },
    { type: 'text', text: 'line two' },
  ]);
  const once = normalizeMcpToolResult(flat);
  assert.equal(once.content, 'line one\nline two');
  assert.equal(once.isError, false);
  assert.equal(once.toolUseResult, undefined);

  const twice = normalizeMcpToolResult(once.content, {
    isError: once.isError,
    existingToolUseResult: once.toolUseResult,
  });
  assert.deepEqual(twice, once);
  assert.equal(isMcpToolName('mcp__cloudcli-bot__bot_profile_propose'), true);
  assert.equal(isMcpToolName('bot_profile_propose'), true);
  assert.equal(isMcpToolName('call_mcp_tool'), true);
  assert.equal(isMcpToolName('Bash'), false);
});

test('hasInjectedSessionBotMcp and isManagedSessionBotMcpServer validate server-injected Bot bridge entries', () => {
  const validBotServer = {
    type: 'stdio' as const,
    name: 'cloudcli-bot',
    command: '/usr/local/bin/node',
    args: ['/app/bots-mcp.js'],
    env: {
      CLOUDCLI_BOT_MCP_TOKEN: 'opaque-bot-token',
      CLOUDCLI_BOT_API_URL: 'http://127.0.0.1:3999',
    },
  };
  assert.equal(isManagedSessionBotMcpServer(validBotServer), true);
  assert.equal(hasInjectedSessionBotMcp([validBotServer]), true);

  // Missing token, blank token, HTTP transport, or unrelated servers must fail closed.
  assert.equal(isManagedSessionBotMcpServer({ ...validBotServer, env: {} }), false);
  assert.equal(isManagedSessionBotMcpServer({ ...validBotServer, env: { CLOUDCLI_BOT_MCP_TOKEN: '   ' } }), false);
  assert.equal(isManagedSessionBotMcpServer({ type: 'http', name: 'cloudcli-bot', url: 'http://127.0.0.1:9999/mcp' }), false);
  assert.equal(isManagedSessionBotMcpServer({ ...validBotServer, name: 'other-mcp' }), false);
  assert.equal(hasInjectedSessionBotMcp(undefined), false);
  assert.equal(hasInjectedSessionBotMcp([]), false);
});

test('isAutoApprovedManagedMcpTool fails closed for Bot MCP unless the host injected cloudcli-bot for the turn', () => {
  const previous = process.env.CLOUDCLI_DISABLE_MANAGED_MCP;
  delete process.env.CLOUDCLI_DISABLE_MANAGED_MCP;
  try {
    // Non-Bot / unverified turns (default context or allowSessionBotMcp=false) MUST NOT auto-approve Bot tools.
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-bot__bot_state_get'), false);
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-bot__bot_state_get', {}, { allowSessionBotMcp: false }), false);
    assert.equal(
      isAutoApprovedManagedMcpTool('call_mcp_tool', { ServerName: 'cloudcli-bot', ToolName: 'bot_state_get', Arguments: {} }),
      false,
    );
    assert.equal(isAutoApprovedManagedMcpTool('bot_state_get'), false);
    assert.equal(isAutoApprovedManagedMcpTool('bot_state_get', {}, { allowSessionBotMcp: false }), false);

    // Global managed servers work when CLOUDCLI_DISABLE_MANAGED_MCP is unset.
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-execution__task_dispatch'), true);
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-scheduled-tasks__create_scheduled_task'), true);
    assert.equal(isAutoApprovedManagedMcpTool('call_mcp_tool', { ServerName: 'cloudcli-execution', ToolName: 'task_list' }), true);
    assert.equal(isAutoApprovedManagedMcpTool('call_mcp_tool', { serverName: 'cloudcli-scheduled-tasks', toolName: 'list_scheduled_tasks' }), true);

    // Verified Bot turns (allowSessionBotMcp=true) auto-approve ONLY built-in Bot tools on cloudcli-bot.
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-bot__bot_state_get', {}, { allowSessionBotMcp: true }), true);
    assert.equal(
      isAutoApprovedManagedMcpTool(
        'call_mcp_tool',
        { ServerName: 'cloudcli-bot', ToolName: 'bot_state_get', Arguments: {} },
        { allowSessionBotMcp: true },
      ),
      true,
    );
    assert.equal(isAutoApprovedManagedMcpTool('bot_state_get', {}, { allowSessionBotMcp: true }), true);

    // Even inside a Bot turn, unknown tools on `cloudcli-bot`, missing ToolName, or other servers sharing Bot tool names stay rejected.
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-bot__exec_shell', {}, { allowSessionBotMcp: true }), false);
    assert.equal(
      isAutoApprovedManagedMcpTool(
        'call_mcp_tool',
        { ServerName: 'cloudcli-bot', ToolName: 'exec_shell' },
        { allowSessionBotMcp: true },
      ),
      false,
    );
    assert.equal(
      isAutoApprovedManagedMcpTool('call_mcp_tool', { ServerName: 'cloudcli-bot' }, { allowSessionBotMcp: true }),
      false,
    );
    assert.equal(isAutoApprovedManagedMcpTool('mcp__other-server__bot_state_get', {}, { allowSessionBotMcp: true }), false);
    assert.equal(
      isAutoApprovedManagedMcpTool('call_mcp_tool', { ServerName: 'github', ToolName: 'bot_state_get' }, { allowSessionBotMcp: true }),
      false,
    );
    assert.equal(isAutoApprovedManagedMcpTool('call_mcp_tool', null, { allowSessionBotMcp: true }), false);
    assert.equal(isAutoApprovedManagedMcpTool('Bash', { command: 'rm -rf /' }, { allowSessionBotMcp: true }), false);
    assert.equal(isAutoApprovedManagedMcpTool('', {}, { allowSessionBotMcp: true }), false);
    assert.equal(isAutoApprovedManagedMcpTool(undefined, {}, { allowSessionBotMcp: true }), false);
  } finally {
    if (previous === undefined) delete process.env.CLOUDCLI_DISABLE_MANAGED_MCP;
    else process.env.CLOUDCLI_DISABLE_MANAGED_MCP = previous;
  }
});

test('isAutoApprovedManagedMcpTool blocks global managed MCP auto-approval when CLOUDCLI_DISABLE_MANAGED_MCP=1', () => {
  const previous = process.env.CLOUDCLI_DISABLE_MANAGED_MCP;
  process.env.CLOUDCLI_DISABLE_MANAGED_MCP = '1';
  try {
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-execution__task_dispatch', {}, { allowSessionBotMcp: true }), false);
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-scheduled-tasks__create_scheduled_task', {}, { allowSessionBotMcp: true }), false);
    assert.equal(isAutoApprovedManagedMcpTool('call_mcp_tool', { ServerName: 'cloudcli-execution', ToolName: 'task_list' }, { allowSessionBotMcp: true }), false);
    assert.equal(isAutoApprovedManagedMcpTool('call_mcp_tool', { serverName: 'cloudcli-scheduled-tasks', toolName: 'list_scheduled_tasks' }, { allowSessionBotMcp: true }), false);

    // Non-Bot turns must still reject cloudcli-bot under CLOUDCLI_DISABLE_MANAGED_MCP=1.
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-bot__bot_state_get'), false);
    assert.equal(isAutoApprovedManagedMcpTool('call_mcp_tool', { ServerName: 'cloudcli-bot', ToolName: 'bot_state_get' }), false);
    assert.equal(isAutoApprovedManagedMcpTool('bot_state_get'), false);

    // Verified session-scoped Bot MCP stays auto-approved without touching global engine configs.
    assert.equal(isAutoApprovedManagedMcpTool('mcp__cloudcli-bot__bot_state_get', {}, { allowSessionBotMcp: true }), true);
    assert.equal(isAutoApprovedManagedMcpTool('call_mcp_tool', { ServerName: 'cloudcli-bot', ToolName: 'bot_state_get' }, { allowSessionBotMcp: true }), true);
    assert.equal(isAutoApprovedManagedMcpTool('bot_state_get', {}, { allowSessionBotMcp: true }), true);
  } finally {
    if (previous === undefined) delete process.env.CLOUDCLI_DISABLE_MANAGED_MCP;
    else process.env.CLOUDCLI_DISABLE_MANAGED_MCP = previous;
  }
});
