-- Clearing the TMDB token keeps a tombstone row (sealed = NULL) so other devices learn about the removal.
ALTER TABLE user_metadata_keys ALTER COLUMN sealed DROP NOT NULL;
CREATE INDEX IF NOT EXISTS media_metadata_cache_refreshed_idx ON media_metadata_cache (refreshed_at);
