-- ============================================================================
-- FLUX — Bounded Context: Payments & Double-Entry Ledger (Schema: payments)
-- Zero cross-schema foreign keys. Stores transaction references only (no raw cards).
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS payments;

CREATE TABLE IF NOT EXISTS payments.orders (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL,
    tournament_id       UUID NOT NULL,
    team_id             UUID NOT NULL,
    registration_id     UUID NOT NULL,
    gateway             VARCHAR(24) NOT NULL DEFAULT 'razorpay' CHECK (gateway IN ('razorpay', 'cashfree')),
    gateway_order_id    VARCHAR(120) NOT NULL UNIQUE,
    gateway_payment_id  VARCHAR(120) UNIQUE,
    amount_paise        BIGINT NOT NULL CHECK (amount_paise > 0),
    platform_fee_paise  BIGINT NOT NULL DEFAULT 0 CHECK (platform_fee_paise >= 0),
    currency            VARCHAR(8) NOT NULL DEFAULT 'INR',
    status              VARCHAR(24) NOT NULL DEFAULT 'created'
                        CHECK (status IN ('created', 'paid', 'failed', 'refund_pending', 'refunded')),
    idempotency_key     VARCHAR(120) UNIQUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Balanced Double-Entry Ledger (every money movement has matching DEBIT and CREDIT)
CREATE TABLE IF NOT EXISTS payments.ledger_entries (
    id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    transaction_group_id    UUID NOT NULL,
    order_id                UUID NOT NULL REFERENCES payments.orders(id) ON DELETE RESTRICT,
    account_code            VARCHAR(40) NOT NULL
                            CHECK (account_code IN (
                                'player_external', 'platform_escrow', 'platform_fee',
                                'organizer_payable', 'refund_out'
                            )),
    direction               VARCHAR(8) NOT NULL CHECK (direction IN ('debit', 'credit')),
    amount_paise            BIGINT NOT NULL CHECK (amount_paise > 0),
    description             TEXT NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments.refunds (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    order_id            UUID NOT NULL REFERENCES payments.orders(id) ON DELETE RESTRICT,
    amount_paise        BIGINT NOT NULL CHECK (amount_paise > 0),
    reason              TEXT NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
    gateway_refund_id   VARCHAR(120),
    initiated_by        UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at        TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS payments.reconciliation_runs (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    checked_orders      INTEGER NOT NULL DEFAULT 0,
    mismatches_found    INTEGER NOT NULL DEFAULT 0,
    details             JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments.outbox (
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

CREATE INDEX IF NOT EXISTS idx_pay_orders_user ON payments.orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pay_ledger_order ON payments.ledger_entries (order_id, transaction_group_id);
CREATE INDEX IF NOT EXISTS idx_pay_outbox_unpub ON payments.outbox (created_at ASC) WHERE published_at IS NULL;
