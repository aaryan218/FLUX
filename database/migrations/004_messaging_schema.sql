-- ============================================================================
-- FLUX — Bounded Context: Real-Time Messaging (Schema: messaging)
-- Zero cross-schema foreign keys. Partition-ready by conversation_id / team_id.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS messaging;

-- 1. Per-User DM Privacy Preferences
CREATE TABLE IF NOT EXISTS messaging.message_preferences (
    user_id             UUID PRIMARY KEY,
    dm_policy           VARCHAR(32) NOT NULL DEFAULT 'anyone'
                        CHECK (dm_policy IN ('anyone', 'connections_and_team', 'nobody')),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 1:1 Direct Message Conversations (request-gated)
CREATE TABLE IF NOT EXISTS messaging.conversations (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    participant_a       UUID NOT NULL,
    participant_b       UUID NOT NULL,
    initiated_by        UUID NOT NULL,
    request_status      VARCHAR(24) NOT NULL DEFAULT 'pending_request'
                        CHECK (request_status IN ('accepted', 'pending_request', 'declined')),
    last_message_seq    INTEGER NOT NULL DEFAULT 0,
    last_message_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (participant_a, participant_b),
    CONSTRAINT chk_ordered_participants CHECK (participant_a < participant_b)
);

-- 3. 1:1 Direct Messages (strictly ordered by seq_number per conversation)
CREATE TABLE IF NOT EXISTS messaging.messages (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    conversation_id     UUID NOT NULL REFERENCES messaging.conversations(id) ON DELETE CASCADE,
    seq_number          INTEGER NOT NULL,
    sender_id           UUID NOT NULL,
    receiver_id         UUID NOT NULL,
    content             TEXT NOT NULL,
    is_read             BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (conversation_id, seq_number)
);

-- 4. Team Chat Channels (one per team)
CREATE TABLE IF NOT EXISTS messaging.team_channels (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    team_id             UUID NOT NULL UNIQUE,
    name                VARCHAR(120) NOT NULL,
    is_archived         BOOLEAN NOT NULL DEFAULT FALSE,
    last_message_seq    INTEGER NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Team Channel Membership (tracks joined_at boundary & read markers)
CREATE TABLE IF NOT EXISTS messaging.team_channel_members (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    channel_id          UUID NOT NULL REFERENCES messaging.team_channels(id) ON DELETE CASCADE,
    user_id             UUID NOT NULL,
    role                VARCHAR(24) NOT NULL DEFAULT 'member'
                        CHECK (role IN ('captain', 'manager', 'coach', 'member')),
    is_muted            BOOLEAN NOT NULL DEFAULT FALSE,
    last_read_seq       INTEGER NOT NULL DEFAULT 0,
    joined_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    removed_at          TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_msg_active_channel_member
    ON messaging.team_channel_members (channel_id, user_id)
    WHERE removed_at IS NULL;

-- 6. Team Channel Messages
CREATE TABLE IF NOT EXISTS messaging.team_messages (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    channel_id          UUID NOT NULL REFERENCES messaging.team_channels(id) ON DELETE CASCADE,
    seq_number          INTEGER NOT NULL,
    sender_id           UUID NOT NULL,
    sender_role         VARCHAR(24) NOT NULL DEFAULT 'member',
    message_type        VARCHAR(24) NOT NULL DEFAULT 'text'
                        CHECK (message_type IN ('text', 'system', 'announcement')),
    content             TEXT NOT NULL,
    reply_to_id         UUID REFERENCES messaging.team_messages(id) ON DELETE SET NULL,
    is_pinned           BOOLEAN NOT NULL DEFAULT FALSE,
    edited_at           TIMESTAMPTZ,
    deleted_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (channel_id, seq_number)
);

-- 7. Outbox
CREATE TABLE IF NOT EXISTS messaging.outbox (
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

CREATE INDEX IF NOT EXISTS idx_msg_conv_seq ON messaging.messages (conversation_id, seq_number DESC);
CREATE INDEX IF NOT EXISTS idx_msg_unread ON messaging.messages (receiver_id, is_read) WHERE is_read = FALSE;
CREATE INDEX IF NOT EXISTS idx_msg_team_seq ON messaging.team_messages (channel_id, seq_number DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_msg_outbox_unpub ON messaging.outbox (created_at ASC) WHERE published_at IS NULL;
