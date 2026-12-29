'use strict';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const config = require('../shared/config/env');

jest.mock('../shared/db', () => {
  const nodeCrypto = require('crypto');
  const userId1 = '11111111-1111-4111-8111-111111111111';
  const userId2 = '22222222-2222-4222-8222-222222222222';

  const users = [
    { id: userId1, username: 'rohit_igl', display_name: 'Rohit', role: 'player', status: 'active', is_verified: true, token_version: 1 },
    { id: userId2, username: 'viewer', display_name: 'Viewer', role: 'player', status: 'active', is_verified: false, token_version: 1 },
  ];

  const preferences = [];
  const notifItems = [];
  const pushTokens = [];
  const posts = [];
  const postMedia = [];
  const outbox = [];
  const processed = new Set();

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, username, display_name, email, role, status, is_verified, token_version FROM identity.users')) {
        const u = users.find((x) => x.id === params[0]);
        return { rows: u ? [u] : [] };
      }

      if (s.startsWith('SELECT * FROM notifications.preferences WHERE user_id')) {
        const p = preferences.find((x) => x.user_id === params[0]);
        return { rows: p ? [p] : [] };
      }

      if (s.startsWith('INSERT INTO notifications.preferences')) {
        const [uid, pushE, emailE, inappE, qStart, qEnd, tz] = params;
        let p = preferences.find((x) => x.user_id === uid);
        if (!p) {
          p = { user_id: uid, push_enabled: pushE, email_enabled: emailE, inapp_enabled: inappE, quiet_hours_start: qStart, quiet_hours_end: qEnd, timezone: tz };
          preferences.push(p);
        } else {
          Object.assign(p, { push_enabled: pushE, email_enabled: emailE, inapp_enabled: inappE, quiet_hours_start: qStart, quiet_hours_end: qEnd, timezone: tz });
        }
        return { rows: [p] };
      }

      if (s.startsWith('SELECT id FROM notifications.items WHERE user_id = $1 AND dedupe_key')) {
        const hit = notifItems.find((n) => n.user_id === params[0] && n.dedupe_key === params[1]);
        return { rows: hit ? [hit] : [] };
      }

      if (s.startsWith('INSERT INTO notifications.items')) {
        const [uid, type, title, body, data, priority, dedupeKey] = params;
        const n = { id: nodeCrypto.randomUUID(), user_id: uid, type, title, body, data: JSON.parse(data), priority, dedupe_key: dedupeKey, is_read: false, created_at: new Date().toISOString() };
        notifItems.push(n);
        return { rows: [n] };
      }

      if (s.startsWith('SELECT * FROM notifications.items WHERE user_id')) {
        const unreadOnly = s.includes('is_read = FALSE');
        return { rows: notifItems.filter((n) => n.user_id === params[0] && (!unreadOnly || !n.is_read)) };
      }

      if (s.startsWith('UPDATE notifications.items SET is_read = TRUE, read_at = NOW() WHERE id = $1')) {
        const n = notifItems.find((x) => x.id === params[0] && x.user_id === params[1]);
        if (n) n.is_read = true;
        return { rows: n ? [n] : [] };
      }

      if (s.startsWith('SELECT COUNT(*)::int AS count FROM media.posts')) {
        const count = posts.filter((p) => {
          const pm = postMedia.find((m) => m.post_id === p.id);
          return p.author_id === params[0] && p.visibility === 'public' && ['processing', 'published', 'needs_review'].includes(p.moderation_status) && pm?.media_type === 'video';
        }).length;
        return { rows: [{ count }] };
      }

      if (s.startsWith('INSERT INTO media.posts')) {
        const [aid, tid, gid, title, caption, vis] = params;
        const p = { id: nodeCrypto.randomUUID(), author_id: aid, team_id: tid, game_id: gid, title, caption, visibility: vis, moderation_status: 'processing', created_at: new Date().toISOString() };
        posts.push(p);
        return { rows: [p] };
      }

      if (s.startsWith('INSERT INTO media.post_media')) {
        const [pid, mType, objKey, cdnUrl, mime, dur, size] = params;
        const pm = { id: nodeCrypto.randomUUID(), post_id: pid, media_type: mType, object_key: objKey, cdn_url: cdnUrl, mime_type: mime, duration_sec: dur, size_bytes: size, scan_status: 'pending', exif_stripped: false };
        postMedia.push(pm);
        return { rows: [pm] };
      }

      if (s.startsWith('SELECT p.*, pm.media_type, pm.cdn_url, pm.duration_sec FROM media.posts')) {
        const list = posts
          .filter((p) => p.moderation_status === 'published' && p.visibility === 'public')
          .map((p) => {
            const pm = postMedia.find((m) => m.post_id === p.id);
            return { ...p, media_type: pm.media_type, cdn_url: pm.cdn_url, duration_sec: pm.duration_sec };
          });
        return { rows: list };
      }

      if (s.startsWith('SELECT p.*, pm.media_type, pm.cdn_url, pm.duration_sec, pm.scan_status FROM media.posts')) {
        const p = posts.find((x) => x.id === params[0]);
        if (!p) return { rows: [] };
        const pm = postMedia.find((m) => m.post_id === p.id);
        return { rows: [{ ...p, media_type: pm.media_type, cdn_url: pm.cdn_url, scan_status: pm.scan_status }] };
      }

      if (s.startsWith('UPDATE media.posts SET moderation_status')) {
        const p = posts.find((x) => x.id === params[0]);
        if (p) p.moderation_status = params[1];
        return { rows: p ? [p] : [] };
      }

      if (s.startsWith('UPDATE media.post_media SET scan_status')) {
        const pm = postMedia.find((x) => x.post_id === params[0]);
        if (pm) { pm.scan_status = params[1]; pm.exif_stripped = true; }
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO public.processed_events')) {
        const k = `${params[0]}:${params[1]}`;
        if (processed.has(k)) return { rowCount: 0 };
        processed.add(k);
        return { rowCount: 1 };
      }

      if (s.startsWith('INSERT INTO media.outbox')) {
        outbox.push({ event_type: params[2] });
        return { rows: [{ id: nodeCrypto.randomUUID() }] };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    healthCheck: async () => true,
    __ids: { userId1, userId2 },
    __outbox: outbox,
  };
});

const app = require('../app');
const db = require('../shared/db');
const notificationsService = require('./notifications/notifications.service');
const { handleMediaScanJob } = require('../workers/mediaWorker');

function makeToken(userId) {
  return jwt.sign({ sub: userId, role: 'player', tv: 1 }, config.jwt.accessSecret, {
    expiresIn: '15m',
    issuer: 'flux-identity',
    audience: 'flux-api',
  });
}

describe('FLUX Notifications & Media/Posts API (v1)', () => {
  const { userId1, userId2 } = db.__ids;
  const token1 = makeToken(userId1);
  const token2 = makeToken(userId2);

  it('Notifications: respects quiet hours for normal alerts, bypasses for high priority, deduplicates, and marks read', async () => {
    const currentHour = new Date().getHours();
    await request(app)
      .put('/api/v1/notifications/preferences')
      .set('Authorization', `Bearer ${token1}`)
      .send({ quietHoursStart: currentHour, quietHoursEnd: (currentHour + 2) % 24 });

    // Normal priority suppressed during quiet hours
    const normalRes = await notificationsService.createAndDeliverInAppNotification({
      userId: userId1,
      type: 'like',
      title: 'New Like',
      body: 'Someone liked your clip',
      priority: 'normal',
    });
    expect(normalRes.delivered).toBe(false);
    expect(normalRes.reason).toBe('quiet_hours');

    // High priority bypasses quiet hours
    const highRes = await notificationsService.createAndDeliverInAppNotification({
      userId: userId1,
      type: 'security',
      title: 'New Login Detected',
      body: 'Login from Chrome on macOS',
      priority: 'high',
      dedupeKey: 'login-alert-1',
    });
    expect(highRes.delivered).toBe(true);

    // Duplicate dedupeKey skipped
    const dupRes = await notificationsService.createAndDeliverInAppNotification({
      userId: userId1,
      type: 'security',
      title: 'New Login Detected',
      body: 'Login from Chrome on macOS',
      priority: 'high',
      dedupeKey: 'login-alert-1',
    });
    expect(dupRes.delivered).toBe(false);
    expect(dupRes.reason).toBe('deduplicated');

    const listRes = await request(app)
      .get('/api/v1/notifications?unreadOnly=true')
      .set('Authorization', `Bearer ${token1}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.notifications.length).toBe(1);

    const readRes = await request(app)
      .patch(`/api/v1/notifications/${highRes.notification.id}/read`)
      .set('Authorization', `Bearer ${token1}`);
    expect(readRes.status).toBe(200);
    expect(readRes.body.data.notification.is_read).toBe(true);
  });

  it('Media/Posts: enforces 3-clip free-tier cap and hides processing posts until scan worker publishes', async () => {
    const postIds = [];
    for (let i = 1; i <= 3; i++) {
      const urlRes = await request(app)
        .post('/api/v1/posts/upload-url')
        .set('Authorization', `Bearer ${token1}`)
        .send({ mediaType: 'video', mimeType: 'video/mp4', sizeBytes: 5000000, durationSec: 30 });
      expect(urlRes.status).toBe(200);

      const postRes = await request(app)
        .post('/api/v1/posts')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          title: `Clutch Clip #${i}`,
          media: {
            mediaType: 'video',
            objectKey: urlRes.body.data.objectKey,
            cdnUrl: urlRes.body.data.cdnUrl,
            mimeType: 'video/mp4',
            durationSec: 30,
            sizeBytes: 5000000,
          },
        });
      expect(postRes.status).toBe(201);
      expect(postRes.body.data.post.moderation_status).toBe('processing');
      postIds.push(postRes.body.data.post.id);
    }

    // 4th active public clip rejected (free-tier limit = 3)
    const fourthRes = await request(app)
      .post('/api/v1/posts/upload-url')
      .set('Authorization', `Bearer ${token1}`)
      .send({ mediaType: 'video', mimeType: 'video/mp4', sizeBytes: 5000000, durationSec: 30 });
    expect(fourthRes.status).toBe(403);

    // Public feed is empty while posts are in 'processing'
    const feedBefore = await request(app).get('/api/v1/posts');
    expect(feedBefore.status).toBe(200);
    expect(feedBefore.body.data.posts.length).toBe(0);

    // Other user cannot view processing post directly
    const privateView = await request(app)
      .get(`/api/v1/posts/${postIds[0]}`)
      .set('Authorization', `Bearer ${token2}`);
    expect(privateView.status).toBe(404);

    // Media scan worker approves postIds[0] -> moves to published & emits post.published
    await handleMediaScanJob({
      jobId: '99999999-9999-4999-8999-999999999999',
      correlationId: 'corr-media-1',
      payload: { postId: postIds[0] },
    });
    expect(db.__outbox.some((e) => e.event_type === 'post.published')).toBe(true);

    const feedAfter = await request(app).get('/api/v1/posts');
    expect(feedAfter.status).toBe(200);
    expect(feedAfter.body.data.posts.length).toBe(1);
    expect(feedAfter.body.data.posts[0].id).toBe(postIds[0]);
  });
});
