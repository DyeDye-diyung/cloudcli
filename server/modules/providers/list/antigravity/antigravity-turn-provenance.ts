/**
 * Antigravity Turn Provenance & Native Structured Quota Error Inspection
 *
 * Persists minimal per-turn execution provenance (`session_id`, `native_id`,
 * `project_path`, `native_step`, `native_model`, `permission_mode`,
 * `skip_permissions`, `unrestricted_revoked`) in the host SQLite database so
 * strict automated quota resume can verify exact session/step/model/permission
 * continuity without loosening HTTP Agent API or scheduler boundaries.
 *
 * Also inspects `agy` native SQLite conversation step payloads (`CortexStepErrorMessage`)
 * to classify terminal model-quota vs. paid-credit exhaustion using unordered
 * machine-reason sets (`antigravityStructuredQuota: 2`).
 *
 * @module antigravity-turn-provenance
 */

import fsSync from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import Database from 'better-sqlite3';

import { executionsDb, getConnection, hasConnection } from '@/modules/database/index.js';
import type { AnyRecord } from '@/shared/types.js';
import { parseAntigravityWorkspacePath, sanitizeLeafDirectoryName } from '@/shared/utils.js';

import {
  getAntigravityAcpDataRoot,
  getAntigravityDataRoot,
  getAntigravitySummariesDbPath,
  getAntigravityTranscriptCandidates,
} from './antigravity-data-root.js';

/** Persisted per-turn provenance record returned to session model inspection routes. */
export type AntigravityTurnProvenance = {
  sessionId: string;
  nativeId: string;
  projectPath: string;
  nativeStep: number;
  nativeModel: string | null;
  permissionMode: string;
  skipPermissions: boolean;
  unrestrictedRevoked: boolean;
  updatedAt: string;
};

/** Validated strict-resume envelope passed from `chat-websocket.service.ts`. */
export type StrictAntigravityResumeTarget = {
  requestId: string;
  nativeId: string;
  projectPath: string;
  nativeStep: number;
  nativeModel: string;
  permissionMode?: string;
};

type ProvenanceRow = {
  session_id: string;
  native_id: string;
  project_path: string;
  native_step: number;
  native_model: string | null;
  permission_mode: string;
  skip_permissions: number;
  unrestricted_revoked: number;
  updated_at: string;
};

const initializedProvenanceDbs = new WeakSet<object>();
const NATIVE_TRANSCRIPT_MAX_BYTES = 64 * 1024 * 1024;
const NATIVE_TRANSCRIPT_CHUNK_BYTES = 64 * 1024;
const ANTIGRAVITY_MACHINE_REASON_PATTERN = /^[A-Z][A-Z0-9_]{2,63}$/;

function ensureAntigravityTurnProvenanceTable(db: ReturnType<typeof getConnection>): void {
  if (initializedProvenanceDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS antigravity_turn_provenance (
      session_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      project_path TEXT NOT NULL,
      native_step INTEGER NOT NULL,
      native_model TEXT,
      permission_mode TEXT NOT NULL,
      skip_permissions INTEGER NOT NULL,
      unrestricted_revoked INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, native_step)
    )
  `);
  initializedProvenanceDbs.add(db);
}

function mapProvenanceRow(row: ProvenanceRow | undefined): AntigravityTurnProvenance | null {
  if (!row) return null;
  return {
    sessionId: row.session_id,
    nativeId: row.native_id,
    projectPath: row.project_path,
    nativeStep: row.native_step,
    nativeModel: row.native_model ?? null,
    permissionMode: row.permission_mode,
    skipPermissions: row.skip_permissions === 1,
    unrestrictedRevoked: row.unrestricted_revoked === 1,
    updatedAt: row.updated_at,
  };
}

/**
 * Returns true when `sessionId` is bound to an orchestrated Worker task in
 * `execution_tasks`. Worker sessions are excluded from main-session quota
 * auto-resume (`recentTerminal`, `active-model` provenance, terminal quota
 * metadata, and `strictAntigravityResume`).
 */
export function isAntigravityOrchestratedWorker(sessionId: string | null | undefined): boolean {
  if (!sessionId || typeof sessionId !== 'string' || !hasConnection()) return false;
  try {
    return Boolean(executionsDb.getTaskByWorkerSessionId(sessionId));
  } catch {
    return false;
  }
}

/**
 * Reads recent recorded turn-provenance rows for an app session, newest step first.
 * Consumed by `provider.routes.ts` (`GET /:provider/sessions/:sessionId/active-model`).
 */
export function readAntigravityRecentTurnProvenance(
  sessionId: string | null | undefined,
  limit = 8,
): AntigravityTurnProvenance[] {
  if (!sessionId || typeof sessionId !== 'string' || !hasConnection() || isAntigravityOrchestratedWorker(sessionId)) {
    return [];
  }
  try {
    const db = getConnection();
    ensureAntigravityTurnProvenanceTable(db);
    const rows = db.prepare(
      'SELECT session_id, native_id, project_path, native_step, native_model, permission_mode, '
      + 'skip_permissions, unrestricted_revoked, updated_at '
      + 'FROM antigravity_turn_provenance WHERE session_id = ? '
      + 'ORDER BY native_step DESC LIMIT ?',
    ).all(sessionId, limit) as ProvenanceRow[];
    return rows.map(mapProvenanceRow).filter((entry): entry is AntigravityTurnProvenance => entry !== null);
  } catch {
    return [];
  }
}

/**
 * Reads the latest recorded turn-provenance row for an app session.
 * Consumed by `provider.routes.ts` and strict-resume verification.
 */
export function readAntigravityTurnProvenance(
  sessionId: string | null | undefined,
): AntigravityTurnProvenance | null {
  return readAntigravityRecentTurnProvenance(sessionId, 1)[0] ?? null;
}

/**
 * Upserts one turn's provenance row and retains at most 16 recent steps per session.
 * Consumed by `antigravity-runtime.provider.ts` during ACP turn execution.
 */
export function recordAntigravityTurnProvenance(entry: {
  sessionId: string;
  nativeId: string;
  projectPath: string;
  nativeStep: number;
  nativeModel: string | null;
  permissionMode: string;
  skipPermissions: boolean;
}): void {
  if (!entry?.sessionId || !hasConnection()) return;
  try {
    const db = getConnection();
    ensureAntigravityTurnProvenanceTable(db);
    db.prepare(
      'INSERT INTO antigravity_turn_provenance ('
      + 'session_id, native_id, project_path, native_step, native_model, '
      + 'permission_mode, skip_permissions, unrestricted_revoked, updated_at'
      + ') VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?) '
      + 'ON CONFLICT(session_id, native_step) DO UPDATE SET '
      + 'native_id = excluded.native_id, '
      + 'project_path = excluded.project_path, '
      + 'native_model = excluded.native_model, '
      + 'permission_mode = excluded.permission_mode, '
      + 'skip_permissions = excluded.skip_permissions, '
      + 'unrestricted_revoked = 0, '
      + 'updated_at = excluded.updated_at',
    ).run(
      entry.sessionId,
      entry.nativeId,
      entry.projectPath,
      entry.nativeStep,
      entry.nativeModel ?? null,
      entry.permissionMode,
      entry.skipPermissions ? 1 : 0,
      new Date().toISOString(),
    );
    if (entry.permissionMode !== 'bypassPermissions' || !entry.skipPermissions) {
      db.prepare(
        'UPDATE antigravity_turn_provenance SET unrestricted_revoked = 1 WHERE session_id = ? AND native_step < ?',
      ).run(entry.sessionId, entry.nativeStep);
    }
    db.prepare(
      'DELETE FROM antigravity_turn_provenance WHERE session_id = ? AND native_step NOT IN ('
      + 'SELECT native_step FROM antigravity_turn_provenance WHERE session_id = ? ORDER BY native_step DESC LIMIT 16'
      + ')',
    ).run(entry.sessionId, entry.sessionId);
  } catch (error) {
    console.warn('[AntigravityAcp] Failed to record turn provenance:', error);
  }
}

/**
 * Marks all recorded unrestricted provenance rows for a session as revoked when
 * the session switches to a standard permission mode. Consumed by
 * `provider.routes.ts` and `chat-websocket.service.ts`.
 */
export function revokeAntigravityUnrestrictedProvenance(sessionId: string | null | undefined): void {
  if (!sessionId || typeof sessionId !== 'string' || !hasConnection()) return;
  try {
    const db = getConnection();
    ensureAntigravityTurnProvenanceTable(db);
    db.prepare(
      'UPDATE antigravity_turn_provenance SET unrestricted_revoked = 1, updated_at = ? WHERE session_id = ?',
    ).run(new Date().toISOString(), sessionId);
  } catch (error) {
    console.warn('[AntigravityAcp] Failed to revoke unrestricted provenance:', error);
  }
}

/**
 * Parses an untrusted `strictAntigravityResume` record into a typed target,
 * returning null if any required structural invariant is missing.
 * Consumed by `antigravity-runtime.provider.ts` and `chat-websocket.service.ts`.
 */
export function parseStrictAntigravityResumeTarget(raw: unknown): StrictAntigravityResumeTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as AnyRecord;
  if (
    typeof record.requestId !== 'string'
    || typeof record.nativeId !== 'string'
    || typeof record.projectPath !== 'string'
    || typeof record.nativeModel !== 'string'
    || typeof record.nativeStep !== 'number'
    || !Number.isSafeInteger(record.nativeStep)
    || record.nativeStep < 0
  ) {
    return null;
  }
  if (record.permissionMode !== undefined && typeof record.permissionMode !== 'string') {
    return null;
  }
  return {
    requestId: record.requestId,
    nativeId: record.nativeId,
    projectPath: record.projectPath,
    nativeStep: record.nativeStep,
    nativeModel: record.nativeModel,
    ...(typeof record.permissionMode === 'string' ? { permissionMode: record.permissionMode } : {}),
  };
}

/**
 * Verifies that server-recorded turn provenance authorizes resuming `sessionId`
 * at `strict` under `permissionMode`. Consumed by `chat-websocket.service.ts`
 * and `antigravity-runtime.provider.ts`.
 */
export function verifyAntigravityStrictProvenance(
  sessionId: string | null | undefined,
  strict: StrictAntigravityResumeTarget,
  permissionMode: string,
): boolean {
  if (isAntigravityOrchestratedWorker(sessionId)) {
    return false;
  }
  const row = readAntigravityTurnProvenance(sessionId);
  if (permissionMode === 'bypassPermissions') {
    return Boolean(
      row
      && row.nativeId === strict.nativeId
      && row.projectPath === strict.projectPath
      && row.nativeStep === strict.nativeStep
      && row.permissionMode === 'bypassPermissions'
      && row.skipPermissions === true
      && row.unrestrictedRevoked === false
      && (row.nativeModel === null || row.nativeModel === strict.nativeModel),
    );
  }
  if (!['default', 'acceptEdits', 'plan'].includes(permissionMode)) return false;
  if (row && row.nativeId === strict.nativeId && row.nativeStep === strict.nativeStep) {
    return row.permissionMode === permissionMode
      && row.skipPermissions === false
      && (row.nativeModel === null || row.nativeModel === strict.nativeModel);
  }
  return true;
}

function readTranscriptUserSteps(nativeId: string): number[] | null {
  let fd: number | undefined;
  try {
    const safeId = sanitizeLeafDirectoryName(nativeId, 'antigravity session id');
    const transcriptPath = getAntigravityTranscriptCandidates(safeId).find((candidate) => fsSync.existsSync(candidate));
    if (!transcriptPath) return null;
    fd = fsSync.openSync(transcriptPath, 'r');
    const size = fsSync.fstatSync(fd).size;
    if (size <= 0 || size > NATIVE_TRANSCRIPT_MAX_BYTES) return null;
    const buffer = Buffer.allocUnsafe(Math.min(size, NATIVE_TRANSCRIPT_CHUNK_BYTES));
    const decoder = new StringDecoder('utf8');
    const steps: number[] = [];
    let carry = '';
    let offset = 0;
    while (offset < size) {
      const toRead = Math.min(buffer.length, size - offset);
      const bytesRead = fsSync.readSync(fd, buffer, 0, toRead, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
      const chunk = carry + decoder.write(buffer.subarray(0, bytesRead));
      const lines = chunk.split('\n');
      carry = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.includes('"USER_INPUT"')) continue;
        try {
          const entry = JSON.parse(line) as { type?: unknown; step_index?: unknown };
          if (entry?.type === 'USER_INPUT' && typeof entry.step_index === 'number'
            && Number.isSafeInteger(entry.step_index) && entry.step_index >= 0) {
            steps.push(entry.step_index);
          }
        } catch {
          return null;
        }
      }
    }
    carry += decoder.end();
    if (carry.includes('"USER_INPUT"')) {
      try {
        const entry = JSON.parse(carry) as { type?: unknown; step_index?: unknown };
        if (entry?.type === 'USER_INPUT' && typeof entry.step_index === 'number'
          && Number.isSafeInteger(entry.step_index) && entry.step_index >= 0) {
          steps.push(entry.step_index);
        }
      } catch {
        // Ignore trailing partial line while agy is appending.
      }
    }
    return steps;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fsSync.closeSync(fd);
      } catch {
        // Ignore close error on read-only descriptor.
      }
    }
  }
}

function resolveNativeConversationDbPath(nativeId: string): string | null {
  if (!nativeId || typeof nativeId !== 'string') return null;
  try {
    const safeId = sanitizeLeafDirectoryName(nativeId, 'antigravity session id');
    for (const root of [getAntigravityDataRoot(), getAntigravityAcpDataRoot()]) {
      const candidate = path.join(root, 'conversations', `${safeId}.db`);
      if (!fsSync.existsSync(candidate)) continue;
      const stat = fsSync.lstatSync(candidate);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= NATIVE_TRANSCRIPT_MAX_BYTES) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function readNativeDbUserStep(nativeId: string): number | null {
  const dbPath = resolveNativeConversationDbPath(nativeId);
  if (!dbPath) return null;
  let db: Database.Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 500 });
    const row = db.prepare('SELECT MAX(idx) AS max_idx FROM steps WHERE step_type = 14').get() as { max_idx?: unknown } | undefined;
    const step = row?.max_idx;
    return typeof step === 'number' && Number.isSafeInteger(step) && step >= 0 ? step : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Resolves the highest observed native user step index across transcript, conversation DB,
 * and summary index. Consumed by `antigravity-runtime.provider.ts`.
 */
export function readNativeUserStep(nativeId: string | null | undefined): number | null {
  if (!nativeId || typeof nativeId !== 'string') return null;
  const transcriptSteps = readTranscriptUserSteps(nativeId);
  const transcriptStep = transcriptSteps && transcriptSteps.length > 0
    ? transcriptSteps[transcriptSteps.length - 1]
    : null;
  const dbStep = readNativeDbUserStep(nativeId);
  let summaryStep: number | null = null;
  let db: Database.Database | undefined;
  try {
    db = new Database(getAntigravitySummariesDbPath(), { readonly: true, fileMustExist: true, timeout: 500 });
    const row = db.prepare(
      'SELECT last_user_input_step_index FROM conversation_summaries WHERE conversation_id = ? LIMIT 1',
    ).get(nativeId) as { last_user_input_step_index?: unknown } | undefined;
    const step = row?.last_user_input_step_index;
    if (typeof step === 'number' && Number.isSafeInteger(step) && step >= 0) {
      summaryStep = step;
    }
  } catch {
    summaryStep = null;
  } finally {
    db?.close();
  }
  const candidates = [transcriptStep, summaryStep, dbStep].filter((value): value is number => value !== null);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

/**
 * Verifies just before sending a strict-resume prompt that the native conversation head,
 * workspace path, idle status, and provenance still match `strict`.
 * Consumed by `antigravity-runtime.provider.ts`.
 */
export function verifyStrictResumeHead(
  strict: StrictAntigravityResumeTarget,
  sessionId: string | null | undefined,
  permissionMode: string,
): void {
  if (!verifyAntigravityStrictProvenance(sessionId, strict, permissionMode)) {
    throw new Error('Strict Antigravity resume provenance changed');
  }
  const transcriptSteps = readTranscriptUserSteps(strict.nativeId);
  const dbStep = readNativeDbUserStep(strict.nativeId);
  const db = new Database(getAntigravitySummariesDbPath(), { readonly: true, fileMustExist: true, timeout: 500 });
  try {
    const rows = db.prepare(
      'SELECT workspace_uris, last_user_input_step_index, not_fully_idle, killed, app_data_dir '
      + 'FROM conversation_summaries WHERE conversation_id = ? LIMIT 2',
    ).all(strict.nativeId) as Array<{
      workspace_uris: string | null;
      last_user_input_step_index: number;
      not_fully_idle: number;
      killed: number;
      app_data_dir: string;
    }>;
    const row = rows[0];
    const summaryStep = row?.last_user_input_step_index === -1
      && ((Array.isArray(transcriptSteps) && transcriptSteps.length === 1 && transcriptSteps[0] === 0)
        || (transcriptSteps === null && dbStep === 0))
      ? 0
      : row?.last_user_input_step_index;
    const transcriptMatches = transcriptSteps === null
      || (transcriptSteps.length > 0 && transcriptSteps[transcriptSteps.length - 1] === strict.nativeStep);
    const dbMatches = dbStep === null || dbStep === strict.nativeStep;
    if (
      rows.length !== 1
      || parseAntigravityWorkspacePath(row.workspace_uris) !== strict.projectPath
      || summaryStep !== strict.nativeStep
      || !transcriptMatches
      || !dbMatches
      || row.not_fully_idle !== 0
      || row.killed !== 0
      || row.app_data_dir !== 'antigravity-cli'
    ) {
      throw new Error('Strict Antigravity resume native head changed');
    }
  } finally {
    db.close();
  }
}

type ProtoField =
  | { fieldNo: number; wireType: 0; value: number }
  | { fieldNo: number; wireType: 1 | 2 | 5; value: Buffer };

function readProtoVarint(buffer: Buffer, offset: number): { value: number; offset: number } {
  let value = 0n;
  let shift = 0n;
  while (offset < buffer.length) {
    const byte = buffer[offset];
    offset += 1;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: Number(value), offset };
    }
    shift += 7n;
    if (shift > 63n) {
      throw new Error('Invalid protobuf varint');
    }
  }
  throw new Error('Truncated protobuf varint');
}

function iterateProtoFields(buffer: Buffer): ProtoField[] {
  const fields: ProtoField[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const tagInfo = readProtoVarint(buffer, offset);
    offset = tagInfo.offset;
    const fieldNo = tagInfo.value >>> 3;
    const wireType = tagInfo.value & 0x07;
    if (fieldNo <= 0) throw new Error('Invalid protobuf field number');
    if (wireType === 0) {
      const valInfo = readProtoVarint(buffer, offset);
      offset = valInfo.offset;
      fields.push({ fieldNo, wireType: 0, value: valInfo.value });
    } else if (wireType === 1) {
      if (offset + 8 > buffer.length) throw new Error('Truncated protobuf fixed64');
      fields.push({ fieldNo, wireType: 1, value: buffer.subarray(offset, offset + 8) });
      offset += 8;
    } else if (wireType === 2) {
      const lenInfo = readProtoVarint(buffer, offset);
      offset = lenInfo.offset;
      if (lenInfo.value < 0 || offset + lenInfo.value > buffer.length) throw new Error('Truncated protobuf bytes');
      fields.push({ fieldNo, wireType: 2, value: buffer.subarray(offset, offset + lenInfo.value) });
      offset += lenInfo.value;
    } else if (wireType === 5) {
      if (offset + 4 > buffer.length) throw new Error('Truncated protobuf fixed32');
      fields.push({ fieldNo, wireType: 5, value: buffer.subarray(offset, offset + 4) });
      offset += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }
  }
  return fields;
}

function classifyAntigravityMachineReason(token: string): 'quota' | 'credits' | 'other' {
  if (token === 'QUOTA_EXHAUSTED') return 'quota';
  if (token === 'INSUFFICIENT_G1_CREDITS_BALANCE' || token === 'PREPAID_BALANCE_EXHAUSTED') return 'credits';
  return 'other';
}

function collectAntigravityRpcDetailCategories(items: unknown[], categories: Set<string>): void {
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      categories.add('invalid');
      continue;
    }
    const record = item as Record<string, unknown>;
    const typeUrl = typeof record['@type'] === 'string' ? record['@type'].trim() : '';
    if (!typeUrl) {
      categories.add('invalid');
      continue;
    }
    if (!typeUrl.endsWith('/google.rpc.ErrorInfo')) continue;
    const reason = typeof record.reason === 'string' ? record.reason.trim() : '';
    if (!reason || !ANTIGRAVITY_MACHINE_REASON_PATTERN.test(reason)) {
      categories.add('invalid');
      continue;
    }
    categories.add(classifyAntigravityMachineReason(reason));
  }
}

function classifyAntigravityCortexErrorDetails(detailsBytes: Buffer): string | null {
  let isBenign = false;
  const httpCodes = new Set<number>();
  const detailsValues: string[] = [];
  const rpcDetails: string[] = [];
  for (const field of iterateProtoFields(detailsBytes)) {
    if (field.wireType === 0 && typeof field.value === 'number') {
      if (field.fieldNo === 4 && Boolean(field.value)) isBenign = true;
      else if (field.fieldNo === 7 && field.value > 0) httpCodes.add(field.value);
    } else if (field.wireType === 2 && Buffer.isBuffer(field.value)) {
      if (field.fieldNo === 5) {
        const text = field.value.toString('utf8').trim();
        if (text) detailsValues.push(text);
      } else if (field.fieldNo === 10) {
        rpcDetails.push(field.value.toString('utf8').trim());
      }
    }
  }
  if (isBenign) return null;
  const categories = new Set<string>();
  for (const rawItem of rpcDetails) {
    if (!rawItem) {
      categories.add('invalid');
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(rawItem);
      collectAntigravityRpcDetailCategories([parsed], categories);
    } catch {
      categories.add('invalid');
    }
  }
  for (const detailVal of detailsValues) {
    if (ANTIGRAVITY_MACHINE_REASON_PATTERN.test(detailVal)) {
      if (detailVal !== 'RESOURCE_EXHAUSTED') {
        categories.add(classifyAntigravityMachineReason(detailVal));
      }
    } else if (detailVal.startsWith('{')) {
      try {
        const parsedDetail: unknown = JSON.parse(detailVal);
        if (parsedDetail && typeof parsedDetail === 'object' && !Array.isArray(parsedDetail)) {
          const obj = parsedDetail as Record<string, unknown>;
          const errObj = obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
            ? obj.error as Record<string, unknown>
            : obj;
          if (Array.isArray(errObj.details)) {
            collectAntigravityRpcDetailCategories(errObj.details, categories);
          }
        }
      } catch {
        // Non-JSON diagnostic text in field 5 is ignored.
      }
    }
  }
  if (categories.has('quota') && httpCodes.size > 0) {
    for (const code of httpCodes) {
      if (code !== 8 && code !== 429) {
        categories.add('http_status_conflict');
      }
    }
  }
  if (categories.size !== 1 || categories.has('invalid') || categories.has('http_status_conflict')) {
    return null;
  }
  if (categories.has('quota')) return 'antigravity_model_quota_exhausted';
  if (categories.has('credits')) return 'antigravity_credits_exhausted';
  return null;
}

function classifyAntigravityErrorStepPayload(payload: unknown): { isTerminal: boolean; terminalCode: string | null } {
  if (!Buffer.isBuffer(payload)) return { isTerminal: true, terminalCode: null };
  try {
    let errorMessageBytes: Buffer | null = null;
    for (const field of iterateProtoFields(payload)) {
      if (field.fieldNo === 24 && field.wireType === 2 && Buffer.isBuffer(field.value)) {
        errorMessageBytes = field.value;
      }
    }
    if (!errorMessageBytes) return { isTerminal: false, terminalCode: null };
    let detailsBytes: Buffer | null = null;
    let shouldShowModel = false;
    let shouldShowUser = false;
    for (const field of iterateProtoFields(errorMessageBytes)) {
      if (field.fieldNo === 3 && field.wireType === 2 && Buffer.isBuffer(field.value)) {
        detailsBytes = field.value;
      } else if (field.fieldNo === 4 && field.wireType === 0) {
        shouldShowModel = Boolean(field.value);
      } else if (field.fieldNo === 5 && field.wireType === 0) {
        shouldShowUser = Boolean(field.value);
      }
    }
    if (!shouldShowUser || shouldShowModel || !detailsBytes) {
      return { isTerminal: false, terminalCode: null };
    }
    return {
      isTerminal: true,
      terminalCode: classifyAntigravityCortexErrorDetails(detailsBytes),
    };
  } catch {
    return { isTerminal: true, terminalCode: null };
  }
}

/**
 * Inspects `conversations/<nativeId>.db` for a settled terminal error step in
 * the latest user turn after `minExclusiveUserStep`. Consumed by
 * `antigravity-runtime.provider.ts` when an ACP turn exits with a failure.
 */
export function inspectAntigravityNativeTurnFailure(
  nativeId: string | null | undefined,
  minExclusiveUserStep: number | null = null,
): { settled: boolean; terminalCode: string | null; nativeStep: number | null } {
  if (!nativeId || typeof nativeId !== 'string') {
    return { settled: false, terminalCode: null, nativeStep: null };
  }
  const dbPath = resolveNativeConversationDbPath(nativeId);
  if (!dbPath) {
    return { settled: false, terminalCode: null, nativeStep: null };
  }
  let db: Database.Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 500 });
    const minBound = typeof minExclusiveUserStep === 'number'
      && Number.isSafeInteger(minExclusiveUserStep)
      && minExclusiveUserStep >= 0
      ? minExclusiveUserStep
      : -1;
    const userRow = db.prepare(
      'SELECT idx FROM steps WHERE step_type = 14 AND idx > ? ORDER BY idx DESC LIMIT 1',
    ).get(minBound) as { idx?: unknown } | undefined;
    const turnUserStep = userRow?.idx;
    if (typeof turnUserStep !== 'number' || !Number.isSafeInteger(turnUserStep) || turnUserStep < 0) {
      return { settled: false, terminalCode: null, nativeStep: null };
    }
    const rows = db.prepare(
      'SELECT idx, step_type, step_format, step_payload FROM steps WHERE idx > ? ORDER BY idx ASC LIMIT 4096',
    ).all(turnUserStep) as Array<{
      idx: number;
      step_type: number;
      step_format: number;
      step_payload: unknown;
    }>;
    if (rows.length >= 4096) {
      return { settled: true, terminalCode: null, nativeStep: turnUserStep };
    }
    const terminalCodes = new Set<string>();
    for (const row of rows) {
      if (row.step_type === 14) {
        return { settled: true, terminalCode: null, nativeStep: null };
      }
      if (row.step_type === 15) {
        terminalCodes.clear();
      } else if (row.step_type === 17) {
        if (row.step_format !== 0) {
          return { settled: true, terminalCode: null, nativeStep: turnUserStep };
        }
        const parsed = classifyAntigravityErrorStepPayload(row.step_payload);
        if (parsed.isTerminal) {
          terminalCodes.add(parsed.terminalCode ?? 'non_quota_error');
        }
      }
    }
    const singleCode = terminalCodes.size === 1 ? Array.from(terminalCodes)[0] : null;
    return {
      settled: terminalCodes.size > 0,
      terminalCode: singleCode && singleCode !== 'non_quota_error' ? singleCode : null,
      nativeStep: turnUserStep,
    };
  } catch {
    return { settled: false, terminalCode: null, nativeStep: null };
  } finally {
    db?.close();
  }
}
