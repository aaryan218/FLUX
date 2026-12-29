'use strict';

const crypto = require('crypto');
const db = require('../../shared/db');
const config = require('../../shared/config/env');
const { publishEvent } = require('../../shared/kafka/outbox');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../shared/errors');

const FREE_PUBLIC_CLIP_LIMIT = 3;
const MAX_VIDEO_DURATION_SEC = 60;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB

const ALLOWED_MIMES = {
  photo: ['image/jpeg', 'image/png', 'image/webp'],
  video: ['video/mp4', 'video/webm'],
};

async function countActivePublicVideoClips(userId, client = db) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM media.posts p
     JOIN media.post_media pm ON pm.post_id = p.id
     WHERE p.author_id = $1
       AND p.visibility = 'public'
       AND p.moderation_status IN ('processing', 'published', 'needs_review')
       AND pm.media_type = 'video'`,
    [userId]
  );
  return rows[0].count;
}

async function requestUploadUrl(userId, { mediaType, mimeType, sizeBytes, durationSec }) {
  if (!ALLOWED_MIMES[mediaType]?.includes(mimeType)) {
    throw new BadRequestError(`Unsupported MIME type ${mimeType} for ${mediaType}`);
  }

  if (mediaType === 'photo' && sizeBytes > MAX_PHOTO_BYTES) {
    throw new BadRequestError('Photo exceeds 10 MB limit');
  }
  if (mediaType === 'video') {
    if (sizeBytes > MAX_VIDEO_BYTES) throw new BadRequestError('Video clip exceeds 50 MB limit');
    if (!durationSec || durationSec > MAX_VIDEO_DURATION_SEC) {
      throw new BadRequestError(`Video clips are capped at ${MAX_VIDEO_DURATION_SEC} seconds`);
    }
    const activeClips = await countActivePublicVideoClips(userId);
    if (activeClips >= FREE_PUBLIC_CLIP_LIMIT) {
      throw new ForbiddenError(`Free tier is limited to ${FREE_PUBLIC_CLIP_LIMIT} active public clips`);
    }
  }

  const ext = mimeType.split('/')[1];
  const objectKey = `uploads/${userId}/${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
  const sig = crypto.createHmac('sha256', config.jwt.accessSecret).update(objectKey).digest('hex');

  const baseUploadHost = process.env.S3_PUBLIC_UPLOAD_BASE || 'https://storage.flux.gg';
  const cdnBase = process.env.CDN_BASE_URL || 'https://cdn.flux.gg';

  return {
    objectKey,
    uploadUrl: `${baseUploadHost}/${objectKey}?signature=${sig}`,
    cdnUrl: `${cdnBase}/${objectKey}`,
    expiresInSeconds: 600,
  };
}

async function createPost(userId, { title, caption, visibility = 'public', teamId = null, gameId = null, media }, correlationId) {
  return db.withTransaction(async (client) => {
    if (media.mediaType === 'video' && visibility === 'public') {
      const activeClips = await countActivePublicVideoClips(userId, client);
      if (activeClips >= FREE_PUBLIC_CLIP_LIMIT) {
        throw new ForbiddenError(`Free tier is limited to ${FREE_PUBLIC_CLIP_LIMIT} active public clips`);
      }
    }

    // Nothing is visible publicly until scan & moderation pass (moderation_status = 'processing')
    const postRes = await client.query(
      `INSERT INTO media.posts (author_id, team_id, game_id, title, caption, visibility, moderation_status)
       VALUES ($1, $2, $3, $4, $5, $6, 'processing')
       RETURNING *`,
      [userId, teamId, gameId, title, caption ?? null, visibility]
    );
    const post = postRes.rows[0];

    const mediaRes = await client.query(
      `INSERT INTO media.post_media (
        post_id, media_type, object_key, cdn_url, mime_type, duration_sec, size_bytes, scan_status, exif_stripped
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', FALSE)
      RETURNING *`,
      [
        post.id,
        media.mediaType,
        media.objectKey,
        media.cdnUrl,
        media.mimeType,
        media.durationSec ?? null,
        media.sizeBytes,
      ]
    );

    await publishEvent(client, {
      schema: 'media',
      aggregateType: 'post',
      aggregateId: post.id,
      eventType: 'post.uploaded',
      correlationId,
      payload: {
        postId: post.id,
        authorId: userId,
        mediaType: media.mediaType,
        objectKey: media.objectKey,
      },
    });

    return { post, media: mediaRes.rows[0] };
  });
}

async function listPublicPosts({ gameId, authorId, limit = 20, page = 1 }) {
  const conds = [`p.moderation_status = 'published'`, `p.visibility = 'public'`];
  const params = [];

  if (gameId) {
    params.push(gameId);
    conds.push(`p.game_id = $${params.length}`);
  }
  if (authorId) {
    params.push(authorId);
    conds.push(`p.author_id = $${params.length}`);
  }

  const offset = (page - 1) * limit;
  params.push(Math.min(Number(limit) || 20, 50), offset);

  const { rows } = await db.query(
    `SELECT p.*, pm.media_type, pm.cdn_url, pm.duration_sec
     FROM media.posts p
     JOIN media.post_media pm ON pm.post_id = p.id
     WHERE ${conds.join(' AND ')}
     ORDER BY p.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function getPostById(postId, viewerId = null) {
  const { rows } = await db.query(
    `SELECT p.*, pm.media_type, pm.cdn_url, pm.duration_sec, pm.scan_status
     FROM media.posts p
     JOIN media.post_media pm ON pm.post_id = p.id
     WHERE p.id = $1`,
    [postId]
  );
  const post = rows[0];
  if (!post) throw new NotFoundError('Post not found');

  if (post.moderation_status !== 'published' && post.author_id !== viewerId) {
    throw new NotFoundError('Post not found');
  }
  return post;
}

async function updatePostVisibility(postId, userId, visibility) {
  const { rows } = await db.query(
    `UPDATE media.posts
     SET visibility = $3, updated_at = NOW()
     WHERE id = $1 AND author_id = $2
     RETURNING *`,
    [postId, userId, visibility]
  );
  if (!rows[0]) throw new NotFoundError('Post not found or not owned by you');
  return rows[0];
}

async function deletePost(postId, userId) {
  const { rowCount } = await db.query(
    `UPDATE media.posts SET moderation_status = 'takedown', updated_at = NOW() WHERE id = $1 AND author_id = $2`,
    [postId, userId]
  );
  if (rowCount === 0) throw new NotFoundError('Post not found or not owned by you');
}

async function applyMediaScanResult(postId, { passed, needsReview = false, reason = null }, correlationId) {
  return db.withTransaction(async (client) => {
    const nextModStatus = passed ? 'published' : needsReview ? 'needs_review' : 'rejected';
    const nextScanStatus = passed ? 'clean' : 'flagged';

    const { rows } = await client.query(
      `UPDATE media.posts
       SET moderation_status = $2, rejection_reason = $3, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [postId, nextModStatus, reason]
    );
    if (!rows[0]) throw new NotFoundError('Post not found');

    await client.query(
      `UPDATE media.post_media SET scan_status = $2, exif_stripped = TRUE WHERE post_id = $1`,
      [postId, nextScanStatus]
    );

    await publishEvent(client, {
      schema: 'media',
      aggregateType: 'post',
      aggregateId: postId,
      eventType: passed ? 'post.published' : 'post.rejected',
      correlationId,
      payload: { postId, authorId: rows[0].author_id, moderationStatus: nextModStatus },
    });

    return rows[0];
  });
}

module.exports = {
  FREE_PUBLIC_CLIP_LIMIT,
  requestUploadUrl,
  createPost,
  listPublicPosts,
  getPostById,
  updatePostVisibility,
  deletePost,
  applyMediaScanResult,
};
