-- ============================================================================
-- FLUX — Bounded Contexts: Notifications & Media/Posts
-- Zero cross-schema foreign keys.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS notifications;
CREATE SCHEMA IF NOT EXISTS media;

-- ----------------------------------------------------------------------------
-- 1. NOTIFICATIONS SCHEMA
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications.preferences (
    user_id             UUID PRIMARY KEY,
    push_enabled        BOOLEAN NOT NULL DEFAULT TRUE,
    email_enabled       BOOLEAN NOT NULL DEFAULT TRUE,
    inapp_enabled       BOOLEAN NOT NULL DEFAULT TRUE,
    quiet_hours_start   SMALLINT CHECK (quiet_hours_start >= 0 AND quiet_hours_start <= 23),
    quiet_hours_end     SMALLINT CHECK (quiet_hours_end >= 0 AND quiet_hours_end <= 23),
    timezone            VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications.items (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL,
    type                VARCHAR(64) NOT NULL,
    title               VARCHAR(160) NOT NULL,
    body                TEXT NOT NULL,
    data                JSONB NOT NULL DEFAULT '{}'::jsonb,
    priority            VARCHAR(16) NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal')),
    dedupe_key          VARCHAR(120),
    is_read             BOOLEAN NOT NULL DEFAULT FALSE,
    read_at             TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications.push_tokens (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL,
    token               TEXT NOT NULL UNIQUE,
    platform            VARCHAR(16) NOT NULL CHECK (platform IN ('web', 'android', 'ios')),
    last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notif_user_unread ON notifications.items (user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notif_dedupe ON notifications.items (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. MEDIA & POSTS SCHEMA
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.posts (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    author_id           UUID NOT NULL,
    team_id             UUID,
    game_id             UUID,
    title               VARCHAR(140) NOT NULL,
    caption             TEXT,
    visibility          VARCHAR(16) NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'unlisted')),
    moderation_status   VARCHAR(24) NOT NULL DEFAULT 'processing'
                        CHECK (moderation_status IN ('processing', 'published', 'rejected', 'needs_review', 'takedown')),
    rejection_reason    TEXT,
    likes_count         INTEGER NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media.post_media (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    post_id             UUID NOT NULL REFERENCES media.posts(id) ON DELETE CASCADE,
    media_type          VARCHAR(16) NOT NULL CHECK (media_type IN ('photo', 'video')),
    object_key          TEXT NOT NULL,
    cdn_url             TEXT NOT NULL,
    mime_type           VARCHAR(64) NOT NULL,
    duration_sec        SMALLINT CHECK (duration_sec IS NULL OR (duration_sec > 0 AND duration_sec <= 60)),
    size_bytes          BIGINT NOT NULL CHECK (size_bytes > 0),
    scan_status         VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'flagged')),
    exif_stripped       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media.outbox (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    aggregate_type      VARCHAR(64) NOT NULL,
    aggregate_id        UUID NOT NULL,
    event_type          VARCHAR(80) NOT NULL,
    event_version       VARCHAR(16) NOT NULL DEFAULT 'v1',
    correlation_id      UUID NOT NULL,
    payload             JSONB NOT NULL,
    published_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_posts_feed ON media.posts (moderation_status, visibility, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_posts_author ON media.posts (author_id, moderation_status);
CREATE INDEX IF NOT EXISTS idx_media_outbox_unpub ON media.outbox (created_at ASC) WHERE published_at IS NULL;
