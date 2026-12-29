-- ============================================================================
-- FLUX — Bounded Context: Tournaments, Scrims, Results & Rankings (Schema: tournaments)
-- Zero cross-schema foreign keys.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS tournaments;

-- 1. Tournament / Scrim Organizers
CREATE TABLE IF NOT EXISTS tournaments.organizers (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL UNIQUE,
    name                VARCHAR(120) NOT NULL,
    slug                VARCHAR(120) NOT NULL UNIQUE,
    logo_url            TEXT,
    contact_email       VARCHAR(255) NOT NULL,
    bio                 TEXT,
    social_proof        JSONB NOT NULL DEFAULT '{}'::jsonb,
    prior_events_proof  TEXT,
    verification_status VARCHAR(24) NOT NULL DEFAULT 'unverified'
                        CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
    verified_at         TIMESTAMPTZ,
    reputation_score    NUMERIC(4, 2) NOT NULL DEFAULT 5.00,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Tournaments & Scrims
CREATE TABLE IF NOT EXISTS tournaments.events (
    id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organizer_id            UUID NOT NULL REFERENCES tournaments.organizers(id) ON DELETE CASCADE,
    game_id                 UUID NOT NULL,
    title                   VARCHAR(160) NOT NULL,
    description             TEXT,
    format                  VARCHAR(32) NOT NULL DEFAULT 'single_elim'
                            CHECK (format IN ('single_elim', 'double_elim', 'round_robin', 'points_lobby')),
    is_scrim                BOOLEAN NOT NULL DEFAULT FALSE,
    rules                   TEXT,
    region                  VARCHAR(80) NOT NULL DEFAULT 'India',
    state                   VARCHAR(80),
    entry_fee_inr           INTEGER NOT NULL DEFAULT 0 CHECK (entry_fee_inr >= 0),
    prize_pool_inr          INTEGER NOT NULL DEFAULT 0 CHECK (prize_pool_inr >= 0),
    max_teams               INTEGER NOT NULL DEFAULT 16 CHECK (max_teams >= 2),
    roster_size_required    SMALLINT NOT NULL DEFAULT 4,
    starts_at               TIMESTAMPTZ NOT NULL,
    status                  VARCHAR(32) NOT NULL DEFAULT 'open'
                            CHECK (status IN (
                                'draft', 'open', 'locked', 'ongoing',
                                'dispute_window', 'completed', 'cancelled', 'postponed'
                            )),
    dispute_window_ends_at  TIMESTAMPTZ,
    room_id                 VARCHAR(80),
    room_password           VARCHAR(80),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Tournament Registrations (idempotent, stores reusable roster_snapshot)
CREATE TABLE IF NOT EXISTS tournaments.registrations (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tournament_id       UUID NOT NULL REFERENCES tournaments.events(id) ON DELETE CASCADE,
    team_id             UUID NOT NULL,
    registered_by       UUID NOT NULL,
    roster_snapshot     JSONB NOT NULL DEFAULT '[]'::jsonb,
    status              VARCHAR(24) NOT NULL DEFAULT 'approved'
                        CHECK (status IN ('pending', 'approved', 'waitlisted', 'rejected', 'withdrawn')),
    checked_in          BOOLEAN NOT NULL DEFAULT FALSE,
    idempotency_key     VARCHAR(120) UNIQUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tournament_id, team_id)
);

-- 4. Submitted Match / Event Results (48-hour dispute window before verified)
CREATE TABLE IF NOT EXISTS tournaments.match_results (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tournament_id       UUID NOT NULL REFERENCES tournaments.events(id) ON DELETE CASCADE,
    team_id             UUID NOT NULL,
    placement           INTEGER NOT NULL CHECK (placement >= 1),
    points_awarded      NUMERIC(8, 2) NOT NULL DEFAULT 0,
    prize_won_inr       INTEGER NOT NULL DEFAULT 0,
    submitted_by        UUID NOT NULL,
    verification_status VARCHAR(24) NOT NULL DEFAULT 'pending_window'
                        CHECK (verification_status IN ('pending_window', 'under_review', 'verified', 'rejected', 'revoked')),
    verified_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tournament_id, team_id)
);

-- 5. Player & Team Achievements (strictly separates system_verified vs self_reported)
CREATE TABLE IF NOT EXISTS tournaments.achievements (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID,
    team_id             UUID,
    tournament_id       UUID REFERENCES tournaments.events(id) ON DELETE SET NULL,
    match_result_id     UUID REFERENCES tournaments.match_results(id) ON DELETE SET NULL,
    title               VARCHAR(160) NOT NULL,
    placement           INTEGER,
    event_name          VARCHAR(160) NOT NULL,
    event_date          DATE,
    source              VARCHAR(24) NOT NULL DEFAULT 'self_reported'
                        CHECK (source IN ('system_verified', 'self_reported')),
    verification_status VARCHAR(24) NOT NULL DEFAULT 'self_reported'
                        CHECK (verification_status IN ('verified', 'under_review', 'self_reported', 'revoked')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_achievement_owner CHECK (user_id IS NOT NULL OR team_id IS NOT NULL)
);

-- 6. Badges (structurally prevents paid badges from impersonating competitive achievements)
CREATE TABLE IF NOT EXISTS tournaments.badges (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    slug                VARCHAR(64) UNIQUE NOT NULL,
    name                VARCHAR(80) NOT NULL,
    description         TEXT NOT NULL,
    category            VARCHAR(24) NOT NULL CHECK (category IN ('verification', 'achievement', 'activity', 'premium')),
    icon                VARCHAR(64) NOT NULL DEFAULT 'shield-check',
    is_purchasable      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_no_paid_competitive_badge CHECK (NOT (is_purchasable = TRUE AND category IN ('verification', 'achievement')))
);

CREATE TABLE IF NOT EXISTS tournaments.user_badges (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID,
    team_id             UUID,
    badge_id            UUID NOT NULL REFERENCES tournaments.badges(id) ON DELETE CASCADE,
    awarded_reason      TEXT,
    awarded_by          UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Proposed Ranking — Beta
CREATE TABLE IF NOT EXISTS tournaments.rankings (
    id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    game_id                 UUID NOT NULL,
    region                  VARCHAR(80) NOT NULL DEFAULT 'India',
    entity_type             VARCHAR(16) NOT NULL CHECK (entity_type IN ('player', 'team')),
    entity_id               UUID NOT NULL,
    score                   NUMERIC(10, 2) NOT NULL DEFAULT 0,
    verified_events_count   INTEGER NOT NULL DEFAULT 0,
    rank_position           INTEGER NOT NULL DEFAULT 0,
    methodology_version     VARCHAR(24) NOT NULL DEFAULT 'beta-v1',
    computed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (game_id, region, entity_type, entity_id)
);

-- 8. Outbox
CREATE TABLE IF NOT EXISTS tournaments.outbox (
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

CREATE INDEX IF NOT EXISTS idx_tourn_events_discovery ON tournaments.events (game_id, region, status, starts_at);
CREATE INDEX IF NOT EXISTS idx_tourn_regs_event ON tournaments.registrations (tournament_id, status);
CREATE INDEX IF NOT EXISTS idx_tourn_ach_user ON tournaments.achievements (user_id, verification_status);
CREATE INDEX IF NOT EXISTS idx_tourn_rankings_board ON tournaments.rankings (game_id, region, entity_type, score DESC);
CREATE INDEX IF NOT EXISTS idx_tourn_outbox_unpub ON tournaments.outbox (created_at ASC) WHERE published_at IS NULL;
