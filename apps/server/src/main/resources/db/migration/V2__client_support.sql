-- M2: link plays to their canonical row (null for unresolved SVOD titles or E2EE rows).
ALTER TABLE watch_events ADD COLUMN canonical_key VARCHAR(128);
CREATE INDEX watch_events_user_key_idx ON watch_events (user_id, canonical_key, watched_at);

-- media_metadata_cache.media_type holds TMDB's own type: 'movie' or 'tv'.
ALTER TABLE media_metadata_cache ADD CONSTRAINT media_metadata_cache_type_chk CHECK (media_type IN ('movie', 'tv'));

-- REAL loses precision (33.3 -> 33.29999923), which would make clients see a diff on every pull.
ALTER TABLE watch_events ALTER COLUMN progress_pct TYPE DOUBLE PRECISION;
ALTER TABLE canonical_media_state ALTER COLUMN max_progress_pct TYPE DOUBLE PRECISION;
