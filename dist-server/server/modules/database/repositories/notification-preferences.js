/**
 * Notification preferences repository.
 *
 * Stores per-user notification channel/event preferences as JSON.
 */
import { getConnection } from '../../../modules/database/connection.js';
const DEFAULT_NOTIFICATION_PREFERENCES = {
    channels: {
        inApp: false,
        webPush: false,
        desktop: false,
        sound: true,
    },
    events: {
        actionRequired: true,
        stop: true,
        error: true,
    },
};
function normalizeNotificationPreferences(value) {
    const source = value && typeof value === 'object' ? value : {};
    const sourceChannels = source.channels && typeof source.channels === 'object'
        ? source.channels
        : {};
    const extraChannels = Object.fromEntries(Object.entries(sourceChannels)
        .filter(([key, channelValue]) => !['inApp', 'webPush', 'desktop', 'sound'].includes(key) && typeof channelValue === 'boolean'));
    return {
        channels: {
            ...extraChannels,
            inApp: source.channels?.inApp === true,
            webPush: source.channels?.webPush === true,
            desktop: source.channels?.desktop === true,
            sound: source.channels?.sound !== false,
        },
        events: {
            actionRequired: source.events?.actionRequired !== false,
            stop: source.events?.stop !== false,
            error: source.events?.error !== false,
        },
    };
}
export const notificationPreferencesDb = {
    /** Returns the normalized preferences for a user, creating defaults on first read. */
    getNotificationPreferences(userId) {
        const db = getConnection();
        const row = db
            .prepare('SELECT preferences_json FROM user_notification_preferences WHERE user_id = ?')
            .get(userId);
        if (!row) {
            const defaults = normalizeNotificationPreferences(DEFAULT_NOTIFICATION_PREFERENCES);
            db.prepare('INSERT INTO user_notification_preferences (user_id, preferences_json, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)').run(userId, JSON.stringify(defaults));
            return defaults;
        }
        let parsed;
        try {
            parsed = JSON.parse(row.preferences_json);
        }
        catch {
            parsed = DEFAULT_NOTIFICATION_PREFERENCES;
        }
        return normalizeNotificationPreferences(parsed);
    },
    /** Upserts normalized preferences for a user and returns the stored value. */
    updateNotificationPreferences(userId, preferences) {
        const normalized = normalizeNotificationPreferences(preferences);
        const db = getConnection();
        db.prepare(`INSERT INTO user_notification_preferences (user_id, preferences_json, updated_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET
         preferences_json = excluded.preferences_json,
         updated_at = CURRENT_TIMESTAMP`).run(userId, JSON.stringify(normalized));
        return normalized;
    },
    // Legacy aliases used by existing services/routes.
    // userId stays loose because notification callers pass the runtime writer's
    // id, which may be a number or a string; the queries bind either.
    getPreferences(userId) {
        return notificationPreferencesDb.getNotificationPreferences(userId);
    },
    updatePreferences(userId, preferences) {
        return notificationPreferencesDb.updateNotificationPreferences(userId, preferences);
    },
};
//# sourceMappingURL=notification-preferences.js.map