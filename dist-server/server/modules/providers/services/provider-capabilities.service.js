import { providerRegistry } from '../../../modules/providers/provider.registry.js';
import { PROVIDER_CATALOG } from './provider-capabilities.catalog.js';
/**
 * Derives the capability matrix from the provider's registered facets instead
 * of restating it by hand: an optional facet's presence IS the capability.
 * `provider-capabilities.test.ts` pins the derived matrix to an explicit
 * baseline, so a facet added or removed surfaces as a reviewed test delta
 * rather than a silent capability change.
 *
 * - forking rides the optional `fork` facet (transcript branching).
 * - message editing rides `sessions.resolveEditAnchor` (the anchor lookup the
 *   edit flow needs; both integrations that have it also provide the rest).
 * - the token-usage endpoint rides `sessions.getTokenUsage`.
 * - account quota rides `auth.getQuota`, which is already how
 *   `provider-token-usage.service.ts` dispatches the request; spending a
 *   reset card rides `auth.consumeQuotaReset` the same way.
 * - the MCP block is the provider's own declaration, passed through verbatim.
 * - interactive permission prompts ride the runtime's optional `permissions`
 *   gateway (claude's SDK bridge; zcode's engine permission bridge).
 */
function deriveCapabilities(providerId, provider) {
    const catalog = PROVIDER_CATALOG[providerId];
    return {
        provider: providerId,
        permissionModes: [...catalog.permissionModes],
        defaultPermissionMode: catalog.defaultPermissionMode,
        supportsImages: catalog.supportsImages,
        supportsFiles: catalog.supportsFiles,
        supportsAbort: catalog.supportsAbort,
        supportsPermissionRequests: Boolean(provider.runtime?.permissions),
        supportsTokenUsage: typeof provider.sessions?.getTokenUsage === 'function',
        supportsQuota: typeof provider.auth?.getQuota === 'function',
        supportsQuotaReset: typeof provider.auth?.consumeQuotaReset === 'function',
        supportsEffort: catalog.supportsEffort,
        effortLevels: [...catalog.effortLevels],
        supportsSteering: typeof provider.runtime?.steer === 'function',
        // Upstream #1787: clearing context needs a history reader that can read a
        // transcript the session row no longer points at; today only claude does.
        supportsContextClearing: providerId === 'claude',
        supportsSideQuestions: typeof provider.runtime?.askSideQuestion === 'function',
        supportsMessageEditing: typeof provider.sessions?.resolveEditAnchor === 'function',
        supportsSessionForking: provider.fork !== undefined,
        supportsCompaction: catalog.supportsCompaction,
        supportsNativeScheduling: catalog.supportsNativeScheduling,
        mcp: provider.mcp.capabilities,
    };
}
/**
 * Application service exposing the provider capability matrix, derived once
 * at module load from the provider registry and the static catalog.
 */
export const providerCapabilitiesService = {
    getProviderCapabilities(provider) {
        return DERIVED_CAPABILITIES[provider];
    },
    listAllProviderCapabilities() {
        return Object.values(DERIVED_CAPABILITIES);
    },
};
const DERIVED_CAPABILITIES = Object.fromEntries(providerRegistry.listProviders().map((provider) => [
    provider.id,
    deriveCapabilities(provider.id, provider),
]));
//# sourceMappingURL=provider-capabilities.service.js.map