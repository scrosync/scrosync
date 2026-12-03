-- StreamSync core schema (M1). All user-owned synced rows carry sync_rev, assigned from user_sync_state.

CREATE TABLE users (
    id            UUID PRIMARY KEY,
    email         VARCHAR(320) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    privacy_mode  VARCHAR(16)  NOT NULL DEFAULT 'HYBRID' CHECK (privacy_mode IN ('HYBRID', 'E2EE')),
    e2ee_salt     BYTEA,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
    id             UUID PRIMARY KEY,
    user_id        UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash     CHAR(64)    NOT NULL UNIQUE,
    family_id      UUID        NOT NULL,
    replaced_by_id UUID,
    expires_at     TIMESTAMPTZ NOT NULL,
    revoked        BOOLEAN     NOT NULL DEFAULT false,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);

CREATE TABLE integration_tokens (
    id           UUID PRIMARY KEY,
    user_id      UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    scope        VARCHAR(32) NOT NULL CHECK (scope IN ('STREMIO_ADDON', 'WEBHOOK_JELLYFIN', 'WEBHOOK_PLEX', 'WEBHOOK_EMBY', 'SCROBBLE_API')),
    token_hash   CHAR(64)    NOT NULL UNIQUE,
    label        VARCHAR(100),
    revoked      BOOLEAN     NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ
);
CREATE INDEX integration_tokens_user_idx ON integration_tokens (user_id);

CREATE TABLE user_sync_state (
    user_id     UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    current_rev BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE watch_events (
    id                  UUID PRIMARY KEY,
    user_id             UUID         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    client_event_id     VARCHAR(64)  NOT NULL,
    provider            VARCHAR(32),
    provider_item_id    VARCHAR(256),
    profile_hash        VARCHAR(64),
    media_type          VARCHAR(16),
    title               TEXT,
    series_title        TEXT,
    season              INT,
    episode             INT,
    watched_at          TIMESTAMPTZ  NOT NULL,
    timestamp_precision VARCHAR(16)  NOT NULL DEFAULT 'exact' CHECK (timestamp_precision IN ('exact', 'day_only', 'unknown')),
    progress_pct        REAL,
    status              VARCHAR(16) CHECK (status IN ('in_progress', 'completed')),
    tmdb_id             INT,
    imdb_id             VARCHAR(16),
    tvdb_id             INT,
    encrypted_payload   BYTEA,
    deleted             BOOLEAN      NOT NULL DEFAULT false,
    updated_at          TIMESTAMPTZ  NOT NULL,
    sync_rev            BIGINT       NOT NULL,
    UNIQUE (user_id, client_event_id)
);
CREATE INDEX watch_events_user_rev_idx ON watch_events (user_id, sync_rev);

CREATE TABLE canonical_media_state (
    user_id              UUID         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    canonical_key        VARCHAR(128) NOT NULL,
    media_type           VARCHAR(16),
    tmdb_id              INT,
    imdb_id              VARCHAR(16),
    tvdb_id              INT,
    season               INT,
    episode              INT,
    status               VARCHAR(16) CHECK (status IN ('plan_to_watch', 'in_progress', 'completed', 'dropped')),
    play_count           INT          NOT NULL DEFAULT 0,
    max_progress_pct     REAL,
    first_watched_at     TIMESTAMPTZ,
    last_watched_at      TIMESTAMPTZ,
    user_rating          SMALLINT CHECK (user_rating BETWEEN 1 AND 10),
    hidden_from_progress BOOLEAN      NOT NULL DEFAULT false,
    manual_override_at   TIMESTAMPTZ,
    encrypted_notes      BYTEA,
    encrypted_payload    BYTEA,
    deleted              BOOLEAN      NOT NULL DEFAULT false,
    updated_at           TIMESTAMPTZ  NOT NULL,
    sync_rev             BIGINT       NOT NULL,
    PRIMARY KEY (user_id, canonical_key)
);
CREATE INDEX canonical_media_state_user_rev_idx ON canonical_media_state (user_id, sync_rev);

CREATE TABLE custom_lists (
    id                UUID PRIMARY KEY,
    user_id           UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    slug              VARCHAR(100),
    name              VARCHAR(200),
    description       TEXT,
    is_smart          BOOLEAN     NOT NULL DEFAULT false,
    smart_filter_json JSONB,
    expose_in_stremio BOOLEAN     NOT NULL DEFAULT false,
    deleted           BOOLEAN     NOT NULL DEFAULT false,
    updated_at        TIMESTAMPTZ NOT NULL,
    sync_rev          BIGINT      NOT NULL
);
CREATE INDEX custom_lists_user_rev_idx ON custom_lists (user_id, sync_rev);

CREATE TABLE list_items (
    list_id       UUID         NOT NULL REFERENCES custom_lists (id) ON DELETE CASCADE,
    canonical_key VARCHAR(128) NOT NULL,
    rank_order    INT,
    added_at      TIMESTAMPTZ,
    deleted       BOOLEAN      NOT NULL DEFAULT false,
    updated_at    TIMESTAMPTZ  NOT NULL,
    sync_rev      BIGINT       NOT NULL,
    PRIMARY KEY (list_id, canonical_key)
);
CREATE INDEX list_items_list_rev_idx ON list_items (list_id, sync_rev);

CREATE TABLE provider_leases (
    user_id          UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider         VARCHAR(32) NOT NULL,
    locked_by_device VARCHAR(64),
    lease_expires_at TIMESTAMPTZ,
    last_synced_at   TIMESTAMPTZ,
    cooldown_until   TIMESTAMPTZ,
    checkpoint_json  JSONB,
    status           VARCHAR(24) NOT NULL DEFAULT 'IDLE'
        CHECK (status IN ('IDLE', 'SYNCING', 'COOLDOWN', 'NEEDS_REAUTH', 'SCHEMA_DRIFT_PAUSED')),
    PRIMARY KEY (user_id, provider)
);

-- Shared across users: provider ids are public catalog facts, not personal data.
CREATE TABLE catalog_mappings (
    provider         VARCHAR(32)  NOT NULL,
    provider_item_id VARCHAR(256) NOT NULL,
    tmdb_id          INT,
    imdb_id          VARCHAR(16),
    tvdb_id          INT,
    media_type       VARCHAR(16),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, provider_item_id)
);

CREATE TABLE media_metadata_cache (
    tmdb_id           INT         NOT NULL,
    media_type        VARCHAR(16) NOT NULL,
    imdb_id           VARCHAR(16),
    tvdb_id           INT,
    title             TEXT,
    poster_path       TEXT,
    runtime_mins      INT,
    release_date      DATE,
    genres_json       JSONB,
    seasons_json      JSONB,
    next_episode_json JSONB,
    refreshed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tmdb_id, media_type)
);

CREATE TABLE external_connections (
    id                    UUID PRIMARY KEY,
    user_id               UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    type                  VARCHAR(32) NOT NULL,
    base_url              TEXT,
    encrypted_credentials BYTEA,
    external_user_id      VARCHAR(128),
    sync_direction        VARCHAR(16) NOT NULL DEFAULT 'INBOUND' CHECK (sync_direction IN ('INBOUND', 'OUTBOUND', 'TWO_WAY')),
    last_synced_at        TIMESTAMPTZ,
    status                VARCHAR(24)
);
CREATE INDEX external_connections_user_idx ON external_connections (user_id);

-- Merge helpers used by /sync/push upserts.

-- Status lattice: a higher rank wins an automated merge.
CREATE FUNCTION ss_status_rank(s TEXT) RETURNS INT IMMUTABLE LANGUAGE sql AS $$
    SELECT CASE s WHEN 'completed' THEN 3 WHEN 'in_progress' THEN 2 WHEN 'dropped' THEN 1 WHEN 'plan_to_watch' THEN 0 ELSE -1 END
$$;

-- exact beats day_only (Netflix) beats unknown (Stremio bitmap import).
CREATE FUNCTION ss_precision_rank(p TEXT) RETURNS INT IMMUTABLE LANGUAGE sql AS $$
    SELECT CASE p WHEN 'exact' THEN 3 WHEN 'day_only' THEN 2 WHEN 'unknown' THEN 1 ELSE 0 END
$$;

-- Who owns the automated fields of a canonical row:
--   1  incoming carries a newer manual edit, so it wins outright;
--  -1  the stored manual edit is newer than any activity in the incoming row, so the stored value stays;
--   0  no manual edit is in play, so merge normally (lattice / max).
CREATE FUNCTION ss_override(in_override TIMESTAMPTZ, in_last_watched TIMESTAMPTZ, cur_override TIMESTAMPTZ) RETURNS INT IMMUTABLE LANGUAGE sql AS $$
    SELECT CASE
        WHEN in_override > COALESCE(cur_override, '-infinity') THEN 1
        WHEN cur_override IS NOT NULL AND COALESCE(in_last_watched, '-infinity') <= cur_override THEN -1
        ELSE 0
    END
$$;
