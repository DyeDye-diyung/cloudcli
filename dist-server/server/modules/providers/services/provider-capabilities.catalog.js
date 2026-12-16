export const PROVIDER_CATALOG = {
    claude: {
        permissionModes: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
        defaultPermissionMode: 'default',
        defaultModel: 'default',
        supportsImages: true,
        supportsFiles: true,
        supportsAbort: true,
        supportsEffort: true,
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
        supportsCompaction: true,
        supportsNativeScheduling: true,
    },
    cursor: {
        permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
        defaultPermissionMode: 'default',
        defaultModel: 'auto',
        supportsImages: true,
        supportsFiles: true,
        supportsAbort: true,
        supportsEffort: false,
        effortLevels: [],
        supportsCompaction: false,
        supportsNativeScheduling: false,
    },
    codex: {
        permissionModes: ['default', 'acceptEdits', 'bypassPermissions'],
        defaultPermissionMode: 'default',
        defaultModel: 'gpt-6.1-sol',
        supportsImages: true,
        supportsFiles: true,
        supportsAbort: true,
        supportsEffort: true,
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        supportsCompaction: true,
        supportsNativeScheduling: false,
    },
    opencode: {
        // Mapped by the runtime onto the service: the read-only `plan` agent
        // (plan), session permission ask-rules (default), shell-ask only
        // (acceptEdits) and no rules (bypassPermissions, the engine default).
        // See resolveOpenCodeSessionSettings in the OpenCode session settings.
        permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
        defaultPermissionMode: 'default',
        defaultModel: 'opencode/gpt-5.6-terra',
        supportsImages: true,
        supportsFiles: true,
        supportsAbort: true,
        supportsEffort: true,
        // Passed on as OpenCode's `--variant`. `thinking` (MiniMax's on/off
        // variant, paired with `none`) is not a strength, so it sorts last.
        effortLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'thinking'],
        supportsCompaction: true,
        supportsNativeScheduling: false,
    },
    zcode: {
        // Mapped by the runtime onto ZCode's session/setMode modes: build
        // (default), edit, plan and yolo. See PERMISSION_MODE_MAP in the
        // zcode runtime adapter.
        permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
        defaultPermissionMode: 'default',
        defaultModel: 'GLM-5.3-Flash',
        // Confirmed on engine 0.17.1: the v4 sendText command takes attachment
        // items ({ref, fileName, mime, bytes}, ref = absolute path); the runtime maps
        // app descriptors onto them. Whether an image reaches the model inline
        // still depends on the model's input modality.
        supportsImages: true,
        supportsFiles: true,
        supportsAbort: true,
        supportsEffort: true,
        effortLevels: ['low', 'high', 'max'],
        supportsCompaction: true,
        supportsNativeScheduling: false,
    },
    antigravity: {
        permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
        defaultPermissionMode: 'default',
        defaultModel: 'gemini-4-argon',
        supportsImages: true,
        supportsFiles: true,
        supportsAbort: true,
        supportsEffort: true,
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        supportsCompaction: true,
        supportsNativeScheduling: false,
    },
};
//# sourceMappingURL=provider-capabilities.catalog.js.map