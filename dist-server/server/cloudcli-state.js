import os from 'node:os';
import path from 'node:path';
/** Resolves the web instance's state root for bootstrap and runtime modules. */
export function cloudcliStatePath(...parts) {
    return path.join(process.env.CLOUDCLI_STATE_DIR || path.join(os.homedir(), '.cloudcli'), ...parts);
}
//# sourceMappingURL=cloudcli-state.js.map