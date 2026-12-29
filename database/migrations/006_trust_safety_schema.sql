-- ============================================================================
-- FLUX — Bounded Context: Trust, Safety, Disputes & Audit (Schema: trust)
-- Zero cross-schema foreign keys.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS trust;

-- 1. Polymorphic Verification Applications (player, team, organizer)
CREATE TABLE IF NOT EXISTS trust.verifications (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    entity_type         VARCHAR(24) NOT NULL CHECK (entity_type IN ('player', 'team', 'organizer')),
    entity_id           UUID NOT NULL,
    submitted_by        UUID NOT NULL,
    payload             JSONB NOT NULL DEFAULT '{}'::jsonb,
    status              VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    reviewed_by         UUID,
    review_notes        TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at         TIMESTAMPTZ
);

-- 2. Universal Reports Queue
CREATE TABLE IF NOT EXISTS trust.reports (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    reporter_id         UUID NOT NULL,
    target_type         VARCHAR(24) NOT NULL CHECK (target_type IN ('user', 'team', 'tournament', 'clip', 'message')),
    target_id           UUID NOT NULL,
    reason              VARCHAR(120) NOT NULL,
    details             TEXT,
    evidence_urls       TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    status              VARCHAR(24) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'triaged', 'resolved', 'dismissed')),
    assigned_to         UUID,
    resolution_notes    TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at         TIMESTAMPTZ
);

-- 3. Tournament Result Disputes
CREATE TABLE IF NOT EXISTS trust.disputes (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tournament_id       UUID NOT NULL,
    match_result_id     UUID,
    raised_by           UUID NOT NULL,
    reason              TEXT NOT NULL,
    evidence_urls       TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    status              VARCHAR(24) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'under_review', 'upheld', 'rejected')),
    resolved_by         UUID,
    resolution_notes    TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at         TIMESTAMPTZ
);

-- 4. Mandatory Immutable Admin & Moderation Audit Log
CREATE TABLE IF NOT EXISTS trust.audit_logs (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    actor_id            UUID NOT NULL,
    actor_role          VARCHAR(32) NOT NULL,
    action              VARCHAR(80) NOT NULL,
    target_type         VARCHAR(32) NOT NULL,
    target_id           UUID,
    reason_code         TEXT NOT NULL,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address          VARCHAR(64),
    correlation_id      UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Outbox
CREATE TABLE IF NOT EXISTS trust.outbox (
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

CREATE INDEX IF NOT EXISTS idx_trust_verif_status ON trust.verifications (status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_trust_reports_status ON trust.reports (status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_trust_disputes_tourn ON trust.disputes (tournament_id, status);
CREATE INDEX IF NOT EXISTS idx_trust_audit_created ON trust.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trust_outbox_unpub ON trust.outbox (created_at ASC) WHERE published_at IS NULL;
