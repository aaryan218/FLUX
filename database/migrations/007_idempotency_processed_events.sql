-- ============================================================================
-- FLUX — Idempotent Consumer Tracking (At-Least-Once Delivery Safe)
-- Ensures every Kafka event and RabbitMQ job is processed at most once per consumer.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.processed_events (
    consumer_name       VARCHAR(80) NOT NULL,
    event_id            UUID NOT NULL,
    processed_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (consumer_name, event_id)
);

CREATE INDEX IF NOT EXISTS idx_processed_events_time ON public.processed_events (processed_at);
