'use strict';

const db = require('../../shared/db');
const { emitToUser } = require('../../shared/socket');
const { NotFoundError } = require('../../shared/errors');

function isWithinQuietHours(prefs, now = new Date()) {
  if (!prefs || prefs.quiet_hours_start === null || prefs.quiet_hours_start === undefined || prefs.quiet_hours_end === null || prefs.quiet_hours_end === undefined) {
    return false;
  }
  const hour = now.getHours();
  const start = prefs.quiet_hours_start;
  const end = prefs.quiet_hours_end;
  if (start <= end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}

async function getPreferences(userId) {
  const { rows } = await db.query(`SELECT * FROM notifications.preferences WHERE user_id = $1`, [userId]);
  return rows[0] || {
    user_id: userId,
    push_enabled: true,
    email_enabled: true,
    inapp_enabled: true,
    quiet_hours_start: null,
    quiet_hours_end: null,
    timezone: 'Asia/Kolkata',
  };
}

async function updatePreferences(userId, fields) {
  const { rows } = await db.query(
    `INSERT INTO notifications.preferences (
      user_id, push_enabled, email_enabled, inapp_enabled, quiet_hours_start, quiet_hours_end, timezone
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (user_id) DO UPDATE SET
      push_enabled = COALESCE($2, notifications.preferences.push_enabled),
      email_enabled = COALESCE($3, notifications.preferences.email_enabled),
      inapp_enabled = COALESCE($4, notifications.preferences.inapp_enabled),
      quiet_hours_start = COALESCE($5, notifications.preferences.quiet_hours_start),
      quiet_hours_end = COALESCE($6, notifications.preferences.quiet_hours_end),
      timezone = COALESCE($7, notifications.preferences.timezone),
      updated_at = NOW()
    RETURNING *`,
    [
      userId,
      fields.pushEnabled ?? true,
      fields.emailEnabled ?? true,
      fields.inappEnabled ?? true,
      fields.quietHoursStart ?? null,
      fields.quietHoursEnd ?? null,
      fields.timezone ?? 'Asia/Kolkata',
    ]
  );
  return rows[0];
}

async function createAndDeliverInAppNotification({
  userId,
  type,
  title,
  body,
  data = {},
  priority = 'normal',
  dedupeKey = null,
}) {
  const prefs = await getPreferences(userId);

  // High-priority (payment/security) bypasses mute & quiet hours (PRD Sec 2.13)
  if (priority !== 'high') {
    if (!prefs.inapp_enabled) return { delivered: false, reason: 'inapp_disabled' };
    if (isWithinQuietHours(prefs)) return { delivered: false, reason: 'quiet_hours' };
  }

  if (dedupeKey) {
    const existing = await db.query(
      `SELECT id FROM notifications.items WHERE user_id = $1 AND dedupe_key = $2 LIMIT 1`,
      [userId, dedupeKey]
    );
    if (existing.rows[0]) {
      return { delivered: false, reason: 'deduplicated' };
    }
  }

  const { rows } = await db.query(
    `INSERT INTO notifications.items (user_id, type, title, body, data, priority, dedupe_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [userId, type, title, body, JSON.stringify(data), priority, dedupeKey]
  );

  emitToUser(userId, 'notification:new', rows[0]);
  return { delivered: true, notification: rows[0] };
}

async function listNotifications(userId, { unreadOnly = false, limit = 30 }) {
  const filter = unreadOnly ? 'AND is_read = FALSE' : '';
  const { rows } = await db.query(
    `SELECT * FROM notifications.items
     WHERE user_id = $1 ${filter}
     ORDER BY created_at DESC
     LIMIT $2`,
    [userId, Math.min(Number(limit) || 30, 100)]
  );
  return rows;
}

async function markRead(userId, notificationId) {
  const { rows } = await db.query(
    `UPDATE notifications.items
     SET is_read = TRUE, read_at = NOW()
     WHERE id = $1 AND user_id = $2
     RETURNING *`,
    [notificationId, userId]
  );
  if (!rows[0]) throw new NotFoundError('Notification not found');
  return rows[0];
}

async function markAllRead(userId) {
  await db.query(
    `UPDATE notifications.items SET is_read = TRUE, read_at = NOW() WHERE user_id = $1 AND is_read = FALSE`,
    [userId]
  );
}

async function registerPushToken(userId, { token, platform }) {
  const { rows } = await db.query(
    `INSERT INTO notifications.push_tokens (user_id, token, platform)
     VALUES ($1, $2, $3)
     ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, last_seen_at = NOW()
     RETURNING *`,
    [userId, token, platform]
  );
  return rows[0];
}

async function removePushToken(userId, token) {
  await db.query(`DELETE FROM notifications.push_tokens WHERE user_id = $1 AND token = $2`, [userId, token]);
}

module.exports = {
  isWithinQuietHours,
  getPreferences,
  updatePreferences,
  createAndDeliverInAppNotification,
  listNotifications,
  markRead,
  markAllRead,
  registerPushToken,
  removePushToken,
};
