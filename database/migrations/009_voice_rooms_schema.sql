-- ============================================================================
-- FLUX — Messaging Bounded Context Extension: Team Voice Rooms (Managed RTC)
-- No server-side recording at MVP (per Section 3.3).
-- ============================================================================

CREATE TABLE IF NOT EXISTS messaging.voice_rooms (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    team_id             UUID NOT NULL UNIQUE,
    room_name           VARCHAR(120) NOT NULL UNIQUE,
    provider            VARCHAR(32) NOT NULL DEFAULT 'livekit'
                        CHECK (provider IN ('livekit', 'agora', '100ms')),
    is_locked           BOOLEAN NOT NULL DEFAULT FALSE,
    token_version       INTEGER NOT NULL DEFAULT 1,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS messaging.call_sessions (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    room_id             UUID NOT NULL REFERENCES messaging.voice_rooms(id) ON DELETE CASCADE,
    user_id             UUID NOT NULL,
    participant_sid     VARCHAR(120),
    joined_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at             TIMESTAMPTZ,
    duration_sec        INTEGER,
    is_muted            BOOLEAN NOT NULL DEFAULT FALSE,
    kicked_by           UUID
);

CREATE INDEX IF NOT EXISTS idx_voice_sessions_active
    ON messaging.call_sessions (room_id, user_id) WHERE left_at IS NULL;
