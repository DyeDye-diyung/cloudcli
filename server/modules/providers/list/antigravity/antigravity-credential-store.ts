/**
 * Antigravity Credential Store Probe
 *
 * Detects an agy login kept outside the OAuth token file, in the operating
 * system's credential store: the macOS login keychain (service `gemini`,
 * account `antigravity-unified` or legacy `antigravity`), the Windows
 * Credential Manager generic credential (`gemini:antigravity-unified` or
 * `gemini:antigravity`), or the Linux Secret Service item (attributes
 * `service=gemini`, `username=antigravity-unified` or `username=antigravity`)
 * — all written by agy through the Go keyring library.
 *
 * Current agy builds (unified login) store credentials under
 * `antigravity-unified`; older agy 1.5 builds used `antigravity`. Probes check
 * `antigravity-unified` first and fall back to `antigravity` so account
 * switches on current agy builds work out of the box without dropping backward
 * compatibility.
 *
 * @module antigravity-credential-store
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * Keyring service and ordered account names (newest unified login format first,
 * legacy format second). Windows Credential Manager joins service + account
 * into a single `service:account` target name.
 *
 * Consumers: `antigravity-auth.provider.ts` and the antigravity test suite.
 */
const ANTIGRAVITY_KEYCHAIN_SERVICE = 'gemini';
const ANTIGRAVITY_KEYCHAIN_ACCOUNTS = ['antigravity-unified', 'antigravity'] as const;
export type AntigravityKeychainAccount = (typeof ANTIGRAVITY_KEYCHAIN_ACCOUNTS)[number];

/**
 * Environment switch that disables every credential-store probe. Test suites
 * set it so a fixture tree stays the only credential source under test.
 */
const SKIP_CREDENTIAL_STORE_ENV = 'CLOUDCLI_ANTIGRAVITY_SKIP_CREDENTIAL_STORE';

/**
 * The pre-refactor probe honored these names. Keep accepting them so an
 * existing test harness or sandbox config does not silently start reading the
 * real keychain after upgrading.
 */
const LEGACY_SKIP_ENV_VARS = ['CLOUDCLI_SKIP_KEYCHAIN', 'CLOUDCLI_ANTIGRAVITY_SKIP_KEYCHAIN'];

/**
 * Runs one read-only credential-store query and returns its stdout. Injectable
 * so tests can exercise all platform probes on any machine.
 *
 * Consumers: platform credential-store helpers in this module and their unit tests.
 */
export type CredentialStoreCommandRunner = (command: string, args: string[]) => string;

function runCredentialStoreCommand(command: string, args: string[]): string {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 3000,
    windowsHide: true,
  });
}

/**
 * Returns the highest-priority Antigravity account entry present in the macOS
 * login keychain (`antigravity-unified` before legacy `antigravity`), or `null`
 * when none exists. `security` is invoked without `-w`, so secret payloads are
 * never read or printed.
 *
 * Consumers: `hasMacKeychainCredential`, `getStoredAntigravityCredentialAccount`,
 * and the antigravity test suite.
 */
export function detectMacKeychainCredentialAccount(
  run: CredentialStoreCommandRunner = runCredentialStoreCommand,
  accounts: readonly AntigravityKeychainAccount[] = ANTIGRAVITY_KEYCHAIN_ACCOUNTS,
): AntigravityKeychainAccount | null {
  for (const account of accounts) {
    try {
      run('security', [
        'find-generic-password',
        '-s', ANTIGRAVITY_KEYCHAIN_SERVICE,
        '-a', account,
      ]);
      return account;
    } catch {
      // Missing item exits non-zero; continue to legacy fallback if any.
    }
  }
  return null;
}

/**
 * macOS login keychain boolean presence wrapper (`antigravity-unified` first,
 * then legacy `antigravity`).
 *
 * Consumers: the antigravity provider test suite (`antigravity.test.ts` and
 * `antigravity-credential-store.test.ts`).
 */
export function hasMacKeychainCredential(
  run: CredentialStoreCommandRunner = runCredentialStoreCommand,
): boolean {
  return detectMacKeychainCredentialAccount(run) !== null;
}

/**
 * Returns the highest-priority Antigravity account entry present in Windows
 * Credential Manager from a single `cmdkey /list` invocation, or `null` when
 * none matches. Unfiltered `cmdkey /list` is used intentionally because
 * `cmdkey /list:<target>` echoes the requested target in its header even when
 * nothing is stored.
 *
 * Consumers: `hasWindowsCredentialManagerCredential`,
 * `getStoredAntigravityCredentialAccount`, and the antigravity test suite.
 */
export function detectWindowsCredentialManagerAccount(
  run: CredentialStoreCommandRunner = runCredentialStoreCommand,
  accounts: readonly AntigravityKeychainAccount[] = ANTIGRAVITY_KEYCHAIN_ACCOUNTS,
): AntigravityKeychainAccount | null {
  try {
    const lines = run('cmdkey', ['/list'])
      .toLowerCase()
      .split(/\r?\n/)
      .map((line) => line.trimEnd());
    // Evaluate in priority order (`antigravity-unified` before `antigravity`),
    // anchoring `target=gemini:<account>` to end-of-line so unrelated suffixes
    // like `target=gemini:antigravity-foo` never match.
    for (const account of accounts) {
      const expectedSuffix = `target=${ANTIGRAVITY_KEYCHAIN_SERVICE}:${account}`;
      if (lines.some((line) => line.endsWith(expectedSuffix))) {
        return account;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Windows Credential Manager boolean presence wrapper (`antigravity-unified`
 * first, then legacy `antigravity`).
 *
 * Consumers: the antigravity provider test suite (`antigravity.test.ts` and
 * `antigravity-credential-store.test.ts`).
 */
export function hasWindowsCredentialManagerCredential(
  run: CredentialStoreCommandRunner = runCredentialStoreCommand,
): boolean {
  return detectWindowsCredentialManagerAccount(run) !== null;
}

/**
 * Session bus address for the Linux probe. It is passed to `gdbus` explicitly
 * instead of relying on the inherited environment: a server started by PM2 (or
 * a systemd user unit) may never have exported `DBUS_SESSION_BUS_ADDRESS` while
 * still owning the standard user bus under the runtime directory.
 */
function getSessionBusAddress(): string | null {
  const explicit = process.env.DBUS_SESSION_BUS_ADDRESS;
  if (explicit) return explicit;
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  // A D-Bus address is always a POSIX path, whatever platform builds it.
  return runtimeDir ? `unix:path=${path.posix.join(runtimeDir, 'bus')}` : null;
}

/**
 * Linux Secret Service: agy writes the login through the Go keyring library
 * into the desktop keyring as a generic item with `service=gemini` and
 * `username=antigravity-unified` (or `username=antigravity` on pre-unified
 * agy 1.5 builds), without creating an OAuth token file on disk.
 *
 * `SearchItems` only returns D-Bus object paths (`(unlocked, locked)`), never
 * secret payloads; a path in either list means the credential exists (an
 * unknown lock state must not read as logged out). Because `SearchItems` exits
 * 0 with `(@ao [], @ao [])` when an attribute pair is absent, any thrown error
 * means `gdbus` or the Secret Service bus itself failed — abort immediately
 * rather than repeating a failing/timing-out bus call for the fallback name.
 *
 * Consumers: `hasLinuxSecretServiceCredential`,
 * `getStoredAntigravityCredentialAccount`, and the antigravity test suite.
 */
export function detectLinuxSecretServiceCredentialAccount(
  run: CredentialStoreCommandRunner = runCredentialStoreCommand,
  accounts: readonly AntigravityKeychainAccount[] = ANTIGRAVITY_KEYCHAIN_ACCOUNTS,
): AntigravityKeychainAccount | null {
  const address = getSessionBusAddress();
  if (!address) return null;
  try {
    for (const account of accounts) {
      const stdout = run('gdbus', [
        'call',
        '--address', address,
        '--dest', 'org.freedesktop.secrets',
        '--object-path', '/org/freedesktop/secrets',
        '--method', 'org.freedesktop.Secret.Service.SearchItems',
        `{'service': '${ANTIGRAVITY_KEYCHAIN_SERVICE}', 'username': '${account}'}`,
      ]);
      // `([objectpath '/org/freedesktop/secrets/collection/login/10'], @ao [])`
      // when found; `(@ao [], @ao [])` when the attributes match nothing.
      if (/objectpath\s+'[^']+'/.test(stdout)) {
        return account;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Linux Secret Service boolean presence wrapper (`antigravity-unified` first,
 * then legacy `antigravity`).
 *
 * Consumers: the antigravity provider test suite (`antigravity.test.ts` and
 * `antigravity-credential-store.test.ts`).
 */
export function hasLinuxSecretServiceCredential(
  run: CredentialStoreCommandRunner = runCredentialStoreCommand,
): boolean {
  return detectLinuxSecretServiceCredentialAccount(run) !== null;
}

/**
 * Returns which Antigravity account key (`antigravity-unified` or legacy
 * `antigravity`) is present in the current platform's OS credential store, or
 * `null` when none exists or credential-store probing is disabled via
 * `CLOUDCLI_ANTIGRAVITY_SKIP_CREDENTIAL_STORE=1`.
 *
 * Consumers: `AntigravityProviderAuth`, `hasStoredAntigravityCredential`, and
 * `antigravity-credential-store.test.ts`.
 */
export function getStoredAntigravityCredentialAccount(
  accounts: readonly AntigravityKeychainAccount[] = ANTIGRAVITY_KEYCHAIN_ACCOUNTS,
): AntigravityKeychainAccount | null {
  if (
    process.env[SKIP_CREDENTIAL_STORE_ENV] === '1'
    || LEGACY_SKIP_ENV_VARS.some((name) => process.env[name] === '1')
  ) {
    return null;
  }
  if (process.platform === 'darwin') {
    return detectMacKeychainCredentialAccount(runCredentialStoreCommand, accounts);
  }
  if (process.platform === 'win32') {
    return detectWindowsCredentialManagerAccount(runCredentialStoreCommand, accounts);
  }
  if (process.platform === 'linux') {
    return detectLinuxSecretServiceCredentialAccount(runCredentialStoreCommand, accounts);
  }
  return null;
}

/**
 * Detects whether agy has login credentials in the current platform's
 * credential store: the macOS keychain, the Windows Credential Manager, or the
 * Linux desktop keyring (Secret Service). Set
 * `CLOUDCLI_ANTIGRAVITY_SKIP_CREDENTIAL_STORE=1` to force a negative result
 * (test isolation).
 *
 * Consumers: `antigravity-credential-store.test.ts`.
 */
export function hasStoredAntigravityCredential(
  accounts: readonly AntigravityKeychainAccount[] = ANTIGRAVITY_KEYCHAIN_ACCOUNTS,
): boolean {
  return getStoredAntigravityCredentialAccount(accounts) !== null;
}
