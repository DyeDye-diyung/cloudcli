import os from 'node:os';
import path from 'node:path';

/**
 * Resolves the web instance's state root (`CLOUDCLI_STATE_DIR` or `~/.cloudcli`).
 * Consumed by server bootstrap (`load-env.ts`) before `.env`-dependent utils evaluate,
 * and re-exported through `server/shared/utils.ts` for runtime feature modules.
 */
export function cloudcliStatePath(...parts: string[]): string {
  return path.join(process.env.CLOUDCLI_STATE_DIR || path.join(os.homedir(), '.cloudcli'), ...parts);
}
