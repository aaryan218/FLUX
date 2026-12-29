-- ============================================================================
-- FLUX — Bounded Context: Identity & Access (Schema: identity)
-- Zero cross-schema foreign keys. Includes Transactional Outbox & Audit Trail.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

CREATE SCHEMA IF NOT EXISTS identity;

CREATE TABLE IF NOT EXISTS identity.users (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email               VARCHAR(255) UNIQUE,
    phone               VARCHAR(32) UNIQUE,
    username            VARCHAR(50) UNIQUE NOT NULL,
    display_name        VARCHAR(100) NOT NULL,
    password_hash       TEXT,
    google_id           VARCHAR(255) UNIQUE,
    avatar_url          TEXT,
    role                VARCHAR(32) NOT NULL DEFAULT 'player'
                        CHECK (role IN (
                            'player', 'team_manager', 'organizer', 'org_owner',
                            'support_agent', 'trust_safety', 'finance_admin', 'super_admin'
                        )),
    status              VARCHAR(24) NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'suspended', 'banned', 'deleted')),
    is_verified         BOOLEAN NOT NULL DEFAULT FALSE,
    email_verified      BOOLEAN NOT NULL DEFAULT FALSE,
    phone_verified      BOOLEAN NOT NULL DEFAULT FALSE,
    age_confirmed       BOOLEAN NOT NULL DEFAULT FALSE,
    date_of_birth       DATE,
    token_version       INTEGER NOT NULL DEFAULT 1,
    deleted_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT identity_users_contact_chk CHECK (
        email IS NOT NULL OR phone IS NOT NULL OR google_id IS NOT NULL
    )
);

-- Family-based refresh token rotation (supports reuse detection & instant family revocation)
CREATE TABLE IF NOT EXISTS identity.refresh_tokens (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
    family_id           UUID NOT NULL,
    token_hash          VARCHAR(128) NOT NULL UNIQUE,
    replaced_by_hash    VARCHAR(128),
    user_agent          TEXT,
    ip_address          VARCHAR(64),
    expires_at          TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Expiring, attempt-capped OTP codes for email & phone verification/login
CREATE TABLE IF NOT EXISTS identity.otp_codes (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    target              VARCHAR(255) NOT NULL,
    channel             VARCHAR(16) NOT NULL CHECK (channel IN ('email', 'phone')),
    purpose             VARCHAR(32) NOT NULL DEFAULT 'login'
                        CHECK (purpose IN ('login', 'register', 'verify_contact', 'recovery')),
    code_hash           VARCHAR(128) NOT NULL,
    attempts            SMALLINT NOT NULL DEFAULT 0,
    max_attempts        SMALLINT NOT NULL DEFAULT 5,
    expires_at          TIMESTAMPTZ NOT NULL,
    consumed_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Transactional Outbox for Identity domain events (Kafka publisher reads from here)
CREATE TABLE IF NOT EXISTS identity.outbox (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    aggregate_type      VARCHAR(64) NOT NULL DEFAULT 'user',
    aggregate_id        UUID NOT NULL,
    event_type          VARCHAR(80) NOT NULL,
    event_version       VARCHAR(16) NOT NULL DEFAULT 'v1',
    correlation_id      UUID NOT NULL,
    payload             JSONB NOT NULL,
    published_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Immutable security audit trail for auth & admin identity events
CREATE TABLE IF NOT EXISTS identity.audit_logs (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    actor_id            UUID,
    actor_role          VARCHAR(32) NOT NULL,
    action              VARCHAR(80) NOT NULL,
    target_id           UUID,
    reason_code         TEXT,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address          VARCHAR(64),
    correlation_id      UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_identity_users_status ON identity.users (status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_identity_users_username_trgm ON identity.users USING gin (username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_identity_rt_user_active ON identity.refresh_tokens (user_id, family_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_identity_otp_lookup ON identity.otp_codes (target, channel, purpose, created_at DESC) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_identity_outbox_unpublished ON identity.outbox (created_at ASC) WHERE published_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_identity_audit_actor ON identity.audit_logs (actor_id, created_at DESC);
