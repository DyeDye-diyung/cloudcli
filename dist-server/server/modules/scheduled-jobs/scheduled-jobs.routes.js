import express from 'express';
import { scheduledJobsService } from '../../modules/scheduled-jobs/services/scheduled-jobs.service.js';
import { runScheduledJobNow } from '../../modules/scheduled-jobs/services/scheduled-job-dispatcher.service.js';
import { scheduledJobsSettingsService } from '../../modules/scheduled-jobs/services/scheduled-jobs-settings.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '../../shared/utils.js';
function readUserId(request) {
    const userId = Number(request.user?.id);
    if (!Number.isInteger(userId)) {
        throw new AppError('Authenticated user is required.', {
            code: 'USER_REQUIRED',
            statusCode: 401,
        });
    }
    return userId;
}
function readString(value, field) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new AppError(`${field} is required.`, {
            code: 'INVALID_REQUEST_BODY',
            statusCode: 400,
        });
    }
    return value;
}
const router = express.Router();
router.get('/settings', asyncHandler(async (_req, res) => {
    res.json(createApiSuccessResponse({ settings: scheduledJobsSettingsService.getSettings() }));
}));
router.put('/settings', asyncHandler(async (req, res) => {
    const body = (req.body ?? {});
    const settings = await scheduledJobsSettingsService.updateSettings({
        enabled: body.enabled,
        // Recorded so MCP tool calls — which carry no session identity — act as
        // the account that turned the feature on.
        ownerUserId: readUserId(req),
    });
    res.json(createApiSuccessResponse({ settings }));
}));
router.get('/status', asyncHandler(async (_req, res) => {
    res.json(createApiSuccessResponse(await scheduledJobsSettingsService.getStatus()));
}));
router.post('/mcp/sync', asyncHandler(async (_req, res) => {
    // Align with the startup reconcile: a disabled feature must not re-register
    // its MCP bridge, even though the bridge itself would 403.
    if (!scheduledJobsSettingsService.isEnabled()) {
        res.status(403).json({ success: false, error: 'Scheduled tasks are disabled in CloudCLI settings.' });
        return;
    }
    const registration = await scheduledJobsSettingsService.registerAgentMcp();
    res.json(createApiSuccessResponse({ registration }));
}));
router.get('/', asyncHandler(async (req, res) => {
    res.json(createApiSuccessResponse(scheduledJobsService.list(readUserId(req), {
        projectPath: typeof req.query.projectPath === 'string' ? req.query.projectPath : undefined,
        sessionId: typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined,
    })));
}));
router.post('/', asyncHandler(async (req, res) => {
    const body = (req.body ?? {});
    const result = scheduledJobsService.create({
        userId: readUserId(req),
        name: body.name,
        provider: body.provider,
        projectPath: body.projectPath,
        sessionId: body.sessionId,
        sessionMode: body.sessionMode,
        rotateAfterDays: body.rotateAfterDays,
        prompt: body.prompt,
        options: body.options,
        cronExpression: body.cronExpression,
        runAt: body.runAt,
        timezone: body.timezone,
    });
    res.status(201).json(createApiSuccessResponse(result));
}));
router.patch('/:id', asyncHandler(async (req, res) => {
    const body = (req.body ?? {});
    const result = scheduledJobsService.update(readUserId(req), readString(req.params.id, 'id'), {
        name: body.name,
        prompt: body.prompt,
        options: body.options,
        cronExpression: body.cronExpression,
        timezone: body.timezone,
        runAt: body.runAt,
        sessionMode: body.sessionMode,
        sessionId: body.sessionId,
        rotateAfterDays: body.rotateAfterDays,
        enabled: body.enabled,
    });
    res.json(createApiSuccessResponse(result));
}));
router.delete('/:id', asyncHandler(async (req, res) => {
    scheduledJobsService.remove(readUserId(req), readString(req.params.id, 'id'));
    res.json(createApiSuccessResponse({ deleted: true }));
}));
router.post('/:id/run', asyncHandler(async (req, res) => {
    const result = await runScheduledJobNow(readUserId(req), readString(req.params.id, 'id'));
    res.status(202).json(createApiSuccessResponse(result));
}));
router.get('/:id/runs', asyncHandler(async (req, res) => {
    res.json(createApiSuccessResponse(scheduledJobsService.listRuns(readUserId(req), readString(req.params.id, 'id'))));
}));
export default router;
//# sourceMappingURL=scheduled-jobs.routes.js.map