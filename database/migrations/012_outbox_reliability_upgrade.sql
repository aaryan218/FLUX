-- ============================================================================
-- FLUX — Migration 012: Outbox Retry, Lease & Poison-Event Hardening
-- Adds attempt_count, next_attempt_at, lease_owner, lease_until, last_error, failed_at
-- across all bounded-context outbox tables for crash-safe publishing.
-- ============================================================================

DO $$
DECLARE
  s TEXT;
BEGIN
  FOREACH s IN ARRAY ARRAY[
    'identity', 'profiles', 'relationships', 'messaging',
    'tournaments', 'trust', 'media', 'payments'
  ]
  LOOP
    EXECUTE format('
      ALTER TABLE %I.outbox
        ADD COLUMN IF NOT EXISTS attempt_count   SMALLINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ADD COLUMN IF NOT EXISTS lease_owner     VARCHAR(80),
        ADD COLUMN IF NOT EXISTS lease_until     TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS last_error      TEXT,
        ADD COLUMN IF NOT EXISTS failed_at       TIMESTAMPTZ;
    ', s);

    EXECUTE format('
      CREATE INDEX IF NOT EXISTS idx_%I_outbox_pending
        ON %I.outbox (next_attempt_at ASC, created_at ASC)
        WHERE published_at IS NULL AND failed_at IS NULL;
    ', s, s);
  END LOOP;
END $$;
