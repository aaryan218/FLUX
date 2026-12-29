-- ============================================================================
-- FLUX — Bounded Context: Profiles, Games, Organizations & Teams (Schema: profiles)
-- Zero cross-schema foreign keys. Includes Transactional Outbox & GIN/Trigram Indexes.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS profiles;

-- 1. Admin-managed Game Configuration (no hardcoded roster limits/roles)
CREATE TABLE IF NOT EXISTS profiles.games (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    slug                VARCHAR(50) UNIQUE NOT NULL,
    name                VARCHAR(100) NOT NULL,
    short_name          VARCHAR(32) NOT NULL,
    min_roster_size     SMALLINT NOT NULL DEFAULT 4,
    max_roster_size     SMALLINT NOT NULL DEFAULT 6,
    roles               TEXT[] NOT NULL DEFAULT ARRAY['IGL', 'Assaulter', 'Support', 'Sniper'],
    rank_tiers          TEXT[] NOT NULL DEFAULT ARRAY['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Ace', 'Conqueror'],
    is_priority         BOOLEAN NOT NULL DEFAULT FALSE,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed priority games idempotently
INSERT INTO profiles.games (slug, name, short_name, min_roster_size, max_roster_size, roles, rank_tiers, is_priority)
VALUES
  ('bgmi', 'Battlegrounds Mobile India', 'BGMI', 4, 6,
   ARRAY['IGL', 'Assaulter', 'Entry Fragger', 'Support', 'Sniper', 'Scout'],
   ARRAY['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Crown', 'Ace', 'Ace Master', 'Ace Dominator', 'Conqueror'],
   TRUE),
  ('free-fire', 'Free Fire MAX', 'FF', 4, 6,
   ARRAY['IGL', 'Rusher', 'Sniper', 'Support', 'Flanker', 'Bomber'],
   ARRAY['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Heroic', 'Grandmaster'],
   TRUE),
  ('cod-mobile', 'Call of Duty: Mobile', 'CODM', 5, 6,
   ARRAY['IGL', 'Slayer', 'OBJ', 'Anchor', 'Support', 'Sniper'],
   ARRAY['Rookie', 'Veteran', 'Elite', 'Pro', 'Master', 'Grandmaster', 'Legendary'],
   TRUE),
  ('valorant', 'VALORANT', 'VAL', 5, 7,
   ARRAY['IGL', 'Duelist', 'Controller', 'Initiator', 'Sentinel', 'Flex'],
   ARRAY['Iron', 'Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Ascendant', 'Immortal', 'Radiant'],
   TRUE),
  ('other', 'Other Competitive Title', 'OTHER', 1, 10,
   ARRAY['IGL', 'Core', 'Support', 'Flex', 'Substitute'],
   ARRAY['Unranked', 'Amateur', 'Semi-Pro', 'Pro'],
   FALSE)
ON CONFLICT (slug) DO NOTHING;

-- 2. Base Player Profile (owned by profiles context; user_id comes from identity)
CREATE TABLE IF NOT EXISTS profiles.player_profiles (
    user_id             UUID PRIMARY KEY,
    username            VARCHAR(50) UNIQUE NOT NULL,
    display_name        VARCHAR(100) NOT NULL,
    real_name           VARCHAR(120),
    is_real_name_public BOOLEAN NOT NULL DEFAULT FALSE,
    avatar_url          TEXT,
    region              VARCHAR(80) NOT NULL DEFAULT 'India',
    state               VARCHAR(80),
    city                VARCHAR(80),
    languages           TEXT[] NOT NULL DEFAULT ARRAY['English', 'Hindi'],
    availability        VARCHAR(120) NOT NULL DEFAULT 'Evenings (IST)',
    bio                 TEXT,
    social_links        JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_verified         BOOLEAN NOT NULL DEFAULT FALSE,
    status              VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'banned', 'deleted')),
    profile_views       INTEGER NOT NULL DEFAULT 0,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Multi-Game Player Profiles (switchable per-game IGN, role, stats, LFT flag)
CREATE TABLE IF NOT EXISTS profiles.player_game_profiles (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id             UUID NOT NULL REFERENCES profiles.player_profiles(user_id) ON DELETE CASCADE,
    game_id             UUID NOT NULL REFERENCES profiles.games(id) ON DELETE RESTRICT,
    ign                 VARCHAR(80) NOT NULL,
    in_game_id          VARCHAR(80),
    role                VARCHAR(60) NOT NULL,
    secondary_role      VARCHAR(60),
    experience_level    VARCHAR(24) NOT NULL DEFAULT 'amateur'
                        CHECK (experience_level IN ('amateur', 'semi-pro', 'pro')),
    rank_tier           VARCHAR(60),
    kd_ratio            NUMERIC(5, 2),
    looking_for_team    BOOLEAN NOT NULL DEFAULT TRUE,
    bio                 TEXT,
    stats_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_primary          BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, game_id)
);

-- 4. Organizations (multi-game brands)
CREATE TABLE IF NOT EXISTS profiles.organizations (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    owner_id            UUID NOT NULL,
    name                VARCHAR(120) NOT NULL UNIQUE,
    slug                VARCHAR(120) NOT NULL UNIQUE,
    logo_url            TEXT,
    description         TEXT,
    region              VARCHAR(80) NOT NULL DEFAULT 'India',
    state               VARCHAR(80),
    social_links        JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_verified         BOOLEAN NOT NULL DEFAULT FALSE,
    status              VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'suspended')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Teams (archived, never deleted; tracks former_names on rename)
CREATE TABLE IF NOT EXISTS profiles.teams (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id     UUID REFERENCES profiles.organizations(id) ON DELETE SET NULL,
    owner_id            UUID NOT NULL,
    game_id             UUID NOT NULL REFERENCES profiles.games(id) ON DELETE RESTRICT,
    name                VARCHAR(120) NOT NULL,
    former_names        TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    tag                 VARCHAR(16) NOT NULL,
    logo_url            TEXT,
    description         TEXT,
    region              VARCHAR(80) NOT NULL DEFAULT 'India',
    state               VARCHAR(80),
    division            VARCHAR(40) NOT NULL DEFAULT 'Open',
    looking_for_players BOOLEAN NOT NULL DEFAULT TRUE,
    required_roles      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    availability        VARCHAR(120) DEFAULT 'Evenings (IST)',
    social_links        JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_verified         BOOLEAN NOT NULL DEFAULT FALSE,
    status              VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'suspended')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Team Roster History (joined_at / left_at preserved so old tournament records never break)
CREATE TABLE IF NOT EXISTS profiles.team_members (
    id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    team_id             UUID NOT NULL REFERENCES profiles.teams(id) ON DELETE CASCADE,
    user_id             UUID NOT NULL,
    game_profile_id     UUID REFERENCES profiles.player_game_profiles(id) ON DELETE SET NULL,
    role                VARCHAR(60) NOT NULL,
    is_captain          BOOLEAN NOT NULL DEFAULT FALSE,
    status              VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'substitute', 'left', 'removed')),
    joined_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at             TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_active_team_member
    ON profiles.team_members (team_id, user_id)
    WHERE status IN ('active', 'substitute');

-- 7. Transactional Outbox for Profiles & Teams events
CREATE TABLE IF NOT EXISTS profiles.outbox (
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

-- 8. Discovery & Search Performance Indexes (p95 < 500ms)
CREATE INDEX IF NOT EXISTS idx_profiles_pp_region_status
    ON profiles.player_profiles (region, state, status) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_profiles_pp_username_trgm
    ON profiles.player_profiles USING gin (username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_profiles_pp_display_trgm
    ON profiles.player_profiles USING gin (display_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_profiles_pgp_discovery
    ON profiles.player_game_profiles (game_id, role, experience_level, looking_for_team);
CREATE INDEX IF NOT EXISTS idx_profiles_pgp_ign_trgm
    ON profiles.player_game_profiles USING gin (ign gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_profiles_teams_discovery
    ON profiles.teams (game_id, region, state, looking_for_players, status);
CREATE INDEX IF NOT EXISTS idx_profiles_teams_name_trgm
    ON profiles.teams USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_profiles_teams_roles_gin
    ON profiles.teams USING gin (required_roles);

CREATE INDEX IF NOT EXISTS idx_profiles_outbox_unpublished
    ON profiles.outbox (created_at ASC) WHERE published_at IS NULL;
