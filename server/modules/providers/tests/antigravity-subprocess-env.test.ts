/**
 * Antigravity Subprocess Env Tests
 *
 * Verifies the agy subprocess environment strips SSH session indicators, which
 * otherwise flip agy's token storage away from the keychain under pm2.
 */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { buildAntigravitySubprocessEnv } from '../list/antigravity/antigravity-subprocess-env.js';

type SavedEnv = Partial<Record<'SSH_TTY' | 'SSH_CONNECTION' | 'SSH_CLIENT', string | undefined>>;

const sshKeys = ['SSH_TTY', 'SSH_CONNECTION', 'SSH_CLIENT'] as const;
const sshSample = '/dev/ttys004';
const saved: SavedEnv = {};

afterEach(() => {
  for (const key of sshKeys) {
    const value = saved[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

test('buildAntigravitySubprocessEnv drops SSH session indicators', () => {
  for (const key of sshKeys) {
    saved[key] = process.env[key];
    process.env[key] = sshSample;
  }

  const env = buildAntigravitySubprocessEnv();

  for (const key of sshKeys) {
    assert.equal(env[key], undefined);
  }
});

test('buildAntigravitySubprocessEnv keeps non-SSH variables', () => {
  const env = buildAntigravitySubprocessEnv();

  assert.equal(env.HOME, process.env.HOME);
  assert.equal(env.PATH, process.env.PATH);
  assert.equal(env.ALL_PROXY, process.env.ALL_PROXY);
});

test('buildAntigravitySubprocessEnv does not mutate the process environment', () => {
  saved.SSH_CONNECTION = process.env.SSH_CONNECTION;
  process.env.SSH_CONNECTION = '192.168.1.2 51000 192.168.1.9 22';

  buildAntigravitySubprocessEnv();

  assert.equal(process.env.SSH_CONNECTION, '192.168.1.2 51000 192.168.1.9 22');
});

test('buildAntigravitySubprocessEnv drops stale inherited DISPLAY', () => {
  const previousDisplay = process.env.DISPLAY;
  process.env.DISPLAY = 'localhost:10.0';
  try {
    const env = buildAntigravitySubprocessEnv();
    assert.equal(env.DISPLAY, undefined);
  } finally {
    if (previousDisplay === undefined) {
      delete process.env.DISPLAY;
    } else {
      process.env.DISPLAY = previousDisplay;
    }
  }
});

test('buildAntigravitySubprocessEnv drops stale inherited CLOUDCLI_EXECUTION_SESSION', () => {
  const previousSession = process.env.CLOUDCLI_EXECUTION_SESSION;
  process.env.CLOUDCLI_EXECUTION_SESSION = 'foreign-instance-session-id';
  try {
    const env = buildAntigravitySubprocessEnv();
    assert.equal(env.CLOUDCLI_EXECUTION_SESSION, undefined);
  } finally {
    if (previousSession === undefined) {
      delete process.env.CLOUDCLI_EXECUTION_SESSION;
    } else {
      process.env.CLOUDCLI_EXECUTION_SESSION = previousSession;
    }
  }
});
