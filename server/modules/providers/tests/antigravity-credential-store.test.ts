/**
 * Antigravity Credential Store & Account-Switch Compatibility Tests
 *
 * Verifies unified (`gemini / antigravity-unified`) and legacy
 * (`gemini / antigravity`) credential detection across Linux Secret Service,
 * macOS Keychain, Windows Credential Manager, and AntigravityProviderAuth
 * token-file / account-switch / sign-out transitions.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AntigravityProviderAuth } from '../list/antigravity/antigravity-auth.provider.js';
import {
  detectLinuxSecretServiceCredentialAccount,
  detectMacKeychainCredentialAccount,
  detectWindowsCredentialManagerAccount,
  getStoredAntigravityCredentialAccount,
  hasLinuxSecretServiceCredential,
  hasMacKeychainCredential,
  hasStoredAntigravityCredential,
  hasWindowsCredentialManagerCredential,
  type AntigravityKeychainAccount,
} from '../list/antigravity/antigravity-credential-store.js';
import { clearEnginePathCache } from '../list/antigravity/antigravity-engine-path.js';

function withEnvValue(key: string, value: string | undefined): () => void {
  const previous = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  return () => {
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  };
}

test('Linux Secret Service probe handles unified-only, legacy-only, dual entries, empty, locked, and D-Bus failures', () => {
  const restoreBus = withEnvValue('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus');
  try {
    // 1. Only new `antigravity-unified` entry present: resolves in 1 gdbus call.
    const unifiedOnlyQueries: string[] = [];
    assert.equal(
      detectLinuxSecretServiceCredentialAccount((_cmd, args) => {
        const query = args.at(-1) ?? '';
        unifiedOnlyQueries.push(query);
        if (query.includes("'username': 'antigravity-unified'")) {
          return "([objectpath '/org/freedesktop/secrets/collection/login/7'], @ao [])";
        }
        return '(@ao [], @ao [])';
      }),
      'antigravity-unified',
    );
    assert.equal(unifiedOnlyQueries.length, 1);

    // 2. Only legacy `antigravity` entry present: falls back on second call.
    const legacyOnlyQueries: string[] = [];
    assert.equal(
      detectLinuxSecretServiceCredentialAccount((_cmd, args) => {
        const query = args.at(-1) ?? '';
        legacyOnlyQueries.push(query);
        if (query.includes("'username': 'antigravity'")) {
          return "([objectpath '/org/freedesktop/secrets/collection/login/3'], @ao [])";
        }
        return '(@ao [], @ao [])';
      }),
      'antigravity',
    );
    assert.equal(legacyOnlyQueries.length, 2);

    // 3. Both new and legacy entries present: prefers `antigravity-unified` and short-circuits.
    const dualQueries: string[] = [];
    assert.equal(
      detectLinuxSecretServiceCredentialAccount((_cmd, args) => {
        dualQueries.push(args.at(-1) ?? '');
        return "([objectpath '/org/freedesktop/secrets/collection/login/9'], @ao [])";
      }),
      'antigravity-unified',
    );
    assert.equal(dualQueries.length, 1);

    // 4. Neither entry present: returns null / false without false-positive login.
    const emptyQueries: string[] = [];
    assert.equal(
      hasLinuxSecretServiceCredential((_cmd, args) => {
        emptyQueries.push(args.at(-1) ?? '');
        return '(@ao [], @ao [])';
      }),
      false,
    );
    assert.equal(emptyQueries.length, 2);

    // 5. Keyring locked: objectpath in second tuple array still counts as stored credential.
    assert.equal(
      detectLinuxSecretServiceCredentialAccount((_cmd, args) => (
        (args.at(-1) ?? '').includes("'username': 'antigravity-unified'")
          ? "(@ao [], [objectpath '/org/freedesktop/secrets/collection/login/7'])"
          : '(@ao [], @ao [])'
      )),
      'antigravity-unified',
    );

    // 6. D-Bus / Secret Service unavailable or timed out: aborts after first failure without retrying fallback.
    let failedAttempts = 0;
    assert.equal(
      hasLinuxSecretServiceCredential(() => {
        failedAttempts += 1;
        throw new Error('org.freedesktop.DBus.Error.ServiceUnknown');
      }),
      false,
    );
    assert.equal(failedAttempts, 1);
  } finally {
    restoreBus();
  }
});

test('macOS Keychain and Windows Credential Manager probes prioritize antigravity-unified and preserve legacy fallback', () => {
  // macOS: unified only
  const macCalls: string[] = [];
  assert.equal(
    detectMacKeychainCredentialAccount((_cmd, args) => {
      const account = args[args.indexOf('-a') + 1];
      macCalls.push(account);
      if (account === 'antigravity-unified') return 'attributes';
      throw new Error('item not found');
    }),
    'antigravity-unified',
  );
  assert.deepEqual(macCalls, ['antigravity-unified']);

  // macOS: legacy fallback when unified is missing
  const macFallbackCalls: string[] = [];
  assert.equal(
    detectMacKeychainCredentialAccount((_cmd, args) => {
      const account = args[args.indexOf('-a') + 1];
      macFallbackCalls.push(account);
      if (account === 'antigravity') return 'attributes';
      throw new Error('item not found');
    }),
    'antigravity',
  );
  assert.deepEqual(macFallbackCalls, ['antigravity-unified', 'antigravity']);
  assert.equal(hasMacKeychainCredential(() => { throw new Error('missing'); }), false);

  // Windows: unified only
  assert.equal(
    detectWindowsCredentialManagerAccount(() => [
      'Currently stored credentials:',
      '    Target: LegacyGeneric:target=gemini:antigravity-unified',
    ].join('\r\n')),
    'antigravity-unified',
  );

  // Windows: both present with legacy printed first -> still resolves `antigravity-unified` in 1 cmdkey call
  let winCalls = 0;
  assert.equal(
    detectWindowsCredentialManagerAccount(() => {
      winCalls += 1;
      return [
        'Currently stored credentials:',
        '    Target: LegacyGeneric:target=gemini:antigravity',
        '    Target: LegacyGeneric:target=gemini:antigravity-unified',
      ].join('\r\n');
    }),
    'antigravity-unified',
  );
  assert.equal(winCalls, 1);

  // Windows: unrelated suffix still rejected
  assert.equal(
    hasWindowsCredentialManagerCredential(() => '    Target: LegacyGeneric:target=gemini:antigravity-other\r\n'),
    false,
  );
  // Environment skip switches suppress host credential-store queries.
  const restoreSkip = withEnvValue('CLOUDCLI_ANTIGRAVITY_SKIP_CREDENTIAL_STORE', '1');
  try {
    assert.equal(getStoredAntigravityCredentialAccount(), null);
    assert.equal(hasStoredAntigravityCredential(), false);
  } finally {
    restoreSkip();
  }
});

test('AntigravityProviderAuth handles unified store login, residual SSH/legacy files, unified-session flag, and live sign-out refresh', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-unified-auth-'));
  const restoreAgyOverride = withEnvValue('CLOUDCLI_ANTIGRAVITY_PATH', undefined);
  const restoreDataDir = withEnvValue('CLOUDCLI_ANTIGRAVITY_DATA_DIR', tempRoot);
  const restoreAgyPath = withEnvValue('CLOUDCLI_AGY_PATH', path.join(tempRoot, 'agy'));
  await fs.writeFile(path.join(tempRoot, 'agy'), '#!/bin/sh\necho "1.5.32"\n', { mode: 0o755 });
  clearEnginePathCache();

  let storeAccountsPresent: Set<AntigravityKeychainAccount> = new Set(['antigravity-unified']);
  const auth = new AntigravityProviderAuth((allowed = ['antigravity-unified', 'antigravity']) => {
    for (const candidate of allowed) {
      if (storeAccountsPresent.has(candidate)) {
        return candidate;
      }
    }
    return null;
  });

  try {
    // 1. Only `antigravity-unified` in OS keyring (no token file on disk): authenticated!
    const unifiedStatus = await auth.getStatus();
    assert.equal(unifiedStatus.installed, true);
    assert.equal(unifiedStatus.authenticated, true);
    assert.equal(unifiedStatus.email, null);
    assert.equal(unifiedStatus.error, undefined);

    // 2. Residual SSH unified file or legacy `antigravity-oauth-token` from previous account
    // must NOT override an active `antigravity-unified` keyring login or leak the old account email.
    const oldJwtPayload = Buffer.from(JSON.stringify({ email: 'old-account@example.com' })).toString('base64url');
    await fs.writeFile(path.join(tempRoot, 'antigravity-oauth-token'), JSON.stringify({
      access_token: 'expired-old-token',
      expiry: new Date(Date.now() - 3600 * 1000).toISOString(),
      id_token: `header.${oldJwtPayload}.sig`,
    }));
    await fs.writeFile(path.join(tempRoot, 'antigravity-unified-oauth-token'), JSON.stringify({
      access_token: 'stale-ssh-token',
      refresh_token: 'stale-ssh-refresh',
      expiry: new Date(Date.now() + 3600 * 1000).toISOString(),
      id_token: `header.${oldJwtPayload}.sig`,
    }));
    const afterSwitchWithResidualFiles = await auth.getStatus();
    assert.equal(afterSwitchWithResidualFiles.authenticated, true);
    assert.equal(afterSwitchWithResidualFiles.email, null);
    assert.equal(afterSwitchWithResidualFiles.error, undefined);

    await fs.rm(path.join(tempRoot, 'antigravity-unified-oauth-token'), { force: true });
    await fs.rm(path.join(tempRoot, 'antigravity-oauth-token'), { force: true });

    // 3. When `antigravity-unified-session` flag exists on disk (`legacy_fallback_disabled`),
    // signing out of `antigravity-unified` reports signed-out even if an ancient `antigravity`
    // keyring item still lingers.
    await fs.writeFile(path.join(tempRoot, 'antigravity-unified-session'), '');
    storeAccountsPresent = new Set(['antigravity']);
    const signedOutWithUnifiedFlag = await auth.getStatus();
    assert.equal(signedOutWithUnifiedFlag.authenticated, false);
    assert.match(signedOutWithUnifiedFlag.error ?? '', /not logged in/);

    // Without the unified-session flag (pre-unified agy install), legacy `antigravity` keyring works.
    await fs.rm(path.join(tempRoot, 'antigravity-unified-session'), { force: true });
    const legacyStoreStatus = await auth.getStatus();
    assert.equal(legacyStoreStatus.authenticated, true);

    // 4. Sign-out transition: keyring cleared -> next status poll immediately reflects logged-out state (no stale cache).
    storeAccountsPresent = new Set();
    const signedOutStatus = await auth.getStatus();
    assert.equal(signedOutStatus.authenticated, false);
    assert.match(signedOutStatus.error ?? '', /not logged in/);

    // 5. Unified file-based token fallback (`antigravity-unified-oauth-token`) works when keyring is absent,
    // and an expired unified file reports `expired` instead of falling back to a stale legacy file.
    const newJwtPayload = Buffer.from(JSON.stringify({ email: 'new-ultra@example.com' })).toString('base64url');
    await fs.writeFile(path.join(tempRoot, 'antigravity-unified-oauth-token'), JSON.stringify({
      access_token: 'valid-token',
      refresh_token: 'valid-refresh',
      expiry: new Date(Date.now() + 3600 * 1000).toISOString(),
      id_token: `header.${newJwtPayload}.sig`,
    }));
    const unifiedFileStatus = await auth.getStatus();
    assert.equal(unifiedFileStatus.authenticated, true);
    assert.equal(unifiedFileStatus.email, 'new-ultra@example.com');

    await fs.writeFile(path.join(tempRoot, 'antigravity-oauth-token'), JSON.stringify({
      access_token: 'legacy-valid-token',
      refresh_token: 'legacy-refresh',
    }));
    await fs.writeFile(path.join(tempRoot, 'antigravity-unified-oauth-token'), JSON.stringify({
      access_token: 'expired-unified-token',
      expiry: new Date(Date.now() - 60 * 1000).toISOString(),
    }));
    const expiredUnifiedFileStatus = await auth.getStatus();
    assert.equal(expiredUnifiedFileStatus.authenticated, false);
    assert.match(expiredUnifiedFileStatus.error ?? '', /expired/);
  } finally {
    restoreAgyPath();
    restoreDataDir();
    restoreAgyOverride();
    clearEnginePathCache();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
