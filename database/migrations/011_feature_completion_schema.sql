-- ============================================================================
-- FLUX — Migration 011: Feature Completion Pack
-- Adds: Tournament brackets (matches), post likes/comments, message reactions.
-- Zero cross-schema foreign keys.
-- ============================================================================

-- 1. Tournament Bracket Matches
CREATE TABLE IF NOT EXISTS tournaments.matches (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    tournament_id       UUID NOT NULL REFERENCES tournaments.events(id) ON DELETE CASCADE,
    round_number        INTEGER NOT NULL CHECK (round_number >= 1),
    match_number        INTEGER NOT NULL CHECK (match_number >= 1),
    team_a_id           UUID,
    team_b_id           UUID,
    winner_team_id      UUID,
    score_a             INTEGER NOT NULL DEFAULT 0,
    score_b             INTEGER NOT NULL DEFAULT 0,
    status              VARCHAR(24) NOT NULL DEFAULT 'scheduled'
                        CHECK (status IN ('scheduled', 'live', 'completed', 'bye', 'disputed')),
    scheduled_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tournament_id, round_number, match_number)
);

CREATE INDEX IF NOT EXISTS idx_tourn_matches_event ON tournaments.matches (tournament_id, round_number, match_number);

-- 2. Post Likes & Comments
CREATE TABLE IF NOT EXISTS media.post_likes (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    post_id             UUID NOT NULL REFERENCES media.posts(id) ON DELETE CASCADE,
    user_id             UUID NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS media.post_comments (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    post_id             UUID NOT NULL REFERENCES media.posts(id) ON DELETE CASCADE,
    author_id           UUID NOT NULL,
    content             TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_comments_post ON media.post_comments (post_id, created_at ASC);

-- 3. Message Emoji Reactions (DM & Team Chat)
CREATE TABLE IF NOT EXISTS messaging.message_reactions (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    message_id          UUID NOT NULL,
    message_scope       VARCHAR(16) NOT NULL CHECK (message_scope IN ('dm', 'team')),
    user_id             UUID NOT NULL,
    emoji               VARCHAR(32) NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (message_id, message_scope, user_id, emoji)
);

CREATE INDEX IF NOT EXISTS idx_msg_reactions_lookup ON messaging.message_reactions (message_id, message_scope);
