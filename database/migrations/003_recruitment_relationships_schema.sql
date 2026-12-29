-- ============================================================================
-- FLUX — Bounded Context: Relationships & Recruitment (Schema: relationships)
-- Zero cross-schema foreign keys.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS relationships;

-- 1. Universal User Blocks (enforced across discovery, recruitment, DMs)
CREATE TABLE IF NOT EXISTS relationships.user_blocks (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    blocker_id          UUID NOT NULL,
    blocked_id          UUID NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (blocker_id, blocked_id),
    CONSTRAINT chk_no_self_block CHECK (blocker_id <> blocked_id)
);

-- 2. Player-to-Player Connections / Follow Graph
CREATE TABLE IF NOT EXISTS relationships.user_connections (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    requester_id        UUID NOT NULL,
    receiver_id         UUID NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'accepted', 'declined')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (requester_id, receiver_id),
    CONSTRAINT chk_no_self_connection CHECK (requester_id <> receiver_id)
);

-- 3. Team Role Postings (open tryouts)
CREATE TABLE IF NOT EXISTS relationships.role_postings (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    team_id             UUID NOT NULL,
    created_by          UUID NOT NULL,
    game_id             UUID NOT NULL,
    role                VARCHAR(60) NOT NULL,
    experience_level    VARCHAR(24) NOT NULL DEFAULT 'amateur'
                        CHECK (experience_level IN ('amateur', 'semi-pro', 'pro')),
    region              VARCHAR(80) NOT NULL DEFAULT 'India',
    description         TEXT NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'open'
                        CHECK (status IN ('open', 'filled', 'closed')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Tryout Applications
CREATE TABLE IF NOT EXISTS relationships.applications (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    posting_id          UUID REFERENCES relationships.role_postings(id) ON DELETE CASCADE,
    team_id             UUID NOT NULL,
    applicant_id        UUID NOT NULL,
    game_profile_id     UUID,
    pitch               TEXT,
    vod_link            TEXT,
    status              VARCHAR(24) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'shortlisted', 'accepted', 'rejected', 'withdrawn')),
    decision_reason     TEXT,
    reviewed_by         UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rel_pending_application
    ON relationships.applications (team_id, applicant_id)
    WHERE status IN ('pending', 'shortlisted');

-- 5. Direct Team Invitations
CREATE TABLE IF NOT EXISTS relationships.team_invitations (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    team_id             UUID NOT NULL,
    user_id             UUID NOT NULL,
    invited_by          UUID NOT NULL,
    role                VARCHAR(60) NOT NULL,
    message             TEXT,
    status              VARCHAR(24) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'accepted', 'declined', 'expired')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    responded_at        TIMESTAMPTZ
);

-- 6. Outbox
CREATE TABLE IF NOT EXISTS relationships.outbox (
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

CREATE INDEX IF NOT EXISTS idx_rel_blocks_pair ON relationships.user_blocks (blocker_id, blocked_id);
CREATE INDEX IF NOT EXISTS idx_rel_conn_users ON relationships.user_connections (requester_id, receiver_id, status);
CREATE INDEX IF NOT EXISTS idx_rel_postings_open ON relationships.role_postings (game_id, region, status, created_at DESC) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_rel_apps_team ON relationships.applications (team_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rel_apps_applicant ON relationships.applications (applicant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rel_outbox_unpub ON relationships.outbox (created_at ASC) WHERE published_at IS NULL;
