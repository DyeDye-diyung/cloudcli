import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import {
  inspectAntigravityNativeTurnFailure,
  parseStrictAntigravityResumeTarget,
  readAntigravityRecentTurnProvenance,
  revokeAntigravityUnrestrictedProvenance,
  verifyAntigravityStrictProvenance,
} from '@/modules/providers/list/antigravity/index.js';
import { recordAntigravityTurnProvenance } from '@/modules/providers/list/antigravity/antigravity-turn-provenance.js';

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = BigInt(value);
  while (remaining >= 0x80n) {
    bytes.push(Number((remaining & 0x7fn) | 0x80n));
    remaining >>= 7n;
  }
  bytes.push(Number(remaining));
  return Buffer.from(bytes);
}

function encodeBytesField(fieldNo: number, payload: Buffer | string): Buffer {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  return Buffer.concat([encodeVarint((fieldNo << 3) | 2), encodeVarint(buf.length), buf]);
}

function encodeVarintField(fieldNo: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((fieldNo << 3) | 0), encodeVarint(value)]);
}

function buildErrorStepPayload(opts: {
  userMessage?: string;
  detailsCode?: string;
  rpcDetails?: unknown[];
  httpCode?: number;
  isBenign?: boolean;
  shouldShowUser?: boolean;
  shouldShowModel?: boolean;
}): Buffer {
  const detailsParts: Buffer[] = [];
  if (opts.userMessage) detailsParts.push(encodeBytesField(1, opts.userMessage));
  if (opts.isBenign) detailsParts.push(encodeVarintField(4, 1));
  if (opts.detailsCode) detailsParts.push(encodeBytesField(5, opts.detailsCode));
  if (opts.httpCode !== undefined) detailsParts.push(encodeVarintField(7, opts.httpCode));
  for (const item of opts.rpcDetails ?? []) {
    detailsParts.push(encodeBytesField(10, JSON.stringify(item)));
  }
  const errorMsgParts: Buffer[] = [
    encodeBytesField(3, Buffer.concat(detailsParts)),
    encodeVarintField(4, opts.shouldShowModel ? 1 : 0),
    encodeVarintField(5, opts.shouldShowUser === false ? 0 : 1),
  ];
  return encodeBytesField(24, Buffer.concat(errorMsgParts));
}

test('turn provenance records, verifies, and revokes unrestricted mode', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-prov-test-'));
  const prevDbPath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tmpDir, 'auth.db');
  closeConnection();
  await initializeDatabase();
  try {
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const nativeId = '22222222-2222-4222-8222-222222222222';
    recordAntigravityTurnProvenance({
      sessionId,
      nativeId,
      projectPath: '/tmp/project',
      nativeStep: 3,
      nativeModel: 'gemini-4-carbon-high',
      permissionMode: 'bypassPermissions',
      skipPermissions: true,
    });
    const rows = readAntigravityRecentTurnProvenance(sessionId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].skipPermissions, true);
    assert.equal(rows[0].unrestrictedRevoked, false);

    const target = parseStrictAntigravityResumeTarget({
      requestId: 'a'.repeat(32),
      nativeId,
      projectPath: '/tmp/project',
      nativeStep: 3,
      nativeModel: 'gemini-4-carbon-high',
      permissionMode: 'bypassPermissions',
    });
    assert.ok(target);
    assert.equal(verifyAntigravityStrictProvenance(sessionId, target, 'bypassPermissions'), true);
    assert.equal(verifyAntigravityStrictProvenance(sessionId, target, 'acceptEdits'), false);

    revokeAntigravityUnrestrictedProvenance(sessionId);
    assert.equal(verifyAntigravityStrictProvenance(sessionId, target, 'bypassPermissions'), false);
  } finally {
    closeConnection();
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('inspectAntigravityNativeTurnFailure enforces v2 strict unordered machine-code classification', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-err-'));
  const prevDataDir = process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR;
  const dataRoot = path.join(tmpHome, 'antigravity-cli');
  const convDir = path.join(dataRoot, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR = dataRoot;

  const writeConvDb = (nativeId: string, payloads: Array<{ type: number; payload?: Buffer }>) => {
    const db = new Database(path.join(convDir, `${nativeId}.db`));
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_format INTEGER, step_payload BLOB)');
    const stmt = db.prepare('INSERT INTO steps (idx, step_type, step_format, step_payload) VALUES (?, ?, 0, ?)');
    payloads.forEach((step, index) => {
      stmt.run(index, step.type, step.payload ?? Buffer.alloc(0));
    });
    db.close();
  };

  try {
    // 1. Consistent QUOTA_EXHAUSTED machine code -> antigravity_model_quota_exhausted
    writeConvDb('conv-quota', [
      { type: 14 },
      {
        type: 17,
        payload: buildErrorStepPayload({
          httpCode: 429,
          rpcDetails: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'QUOTA_EXHAUSTED' }],
        }),
      },
    ]);
    assert.deepEqual(inspectAntigravityNativeTurnFailure('conv-quota'), {
      settled: true,
      terminalCode: 'antigravity_model_quota_exhausted',
      nativeStep: 0,
    });

    // 2. Paid AI credits exhausted -> antigravity_credits_exhausted
    writeConvDb('conv-credits', [
      { type: 14 },
      {
        type: 17,
        payload: buildErrorStepPayload({
          rpcDetails: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'INSUFFICIENT_G1_CREDITS_BALANCE' }],
        }),
      },
    ]);
    assert.deepEqual(inspectAntigravityNativeTurnFailure('conv-credits'), {
      settled: true,
      terminalCode: 'antigravity_credits_exhausted',
      nativeStep: 0,
    });

    // 3. Transient HTTP 429 RATE_LIMIT_EXCEEDED or text-only prose -> settled but null terminalCode
    writeConvDb('conv-429', [
      { type: 14 },
      {
        type: 17,
        payload: buildErrorStepPayload({
          httpCode: 429,
          userMessage: 'You have exhausted your quota on this model.',
          detailsCode: 'RATE_LIMIT_EXCEEDED',
        }),
      },
    ]);
    assert.deepEqual(inspectAntigravityNativeTurnFailure('conv-429'), {
      settled: true,
      terminalCode: null,
      nativeStep: 0,
    });

    // 4. Conflicting machine codes in the same turn -> null terminalCode
    writeConvDb('conv-conflict', [
      { type: 14 },
      {
        type: 17,
        payload: buildErrorStepPayload({
          rpcDetails: [
            { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'QUOTA_EXHAUSTED' },
            { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'MODEL_CAPACITY_EXHAUSTED' },
          ],
        }),
      },
    ]);
    assert.deepEqual(inspectAntigravityNativeTurnFailure('conv-conflict'), {
      settled: true,
      terminalCode: null,
      nativeStep: 0,
    });
  } finally {
    if (prevDataDir === undefined) delete process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR;
    else process.env.CLOUDCLI_ANTIGRAVITY_DATA_DIR = prevDataDir;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
