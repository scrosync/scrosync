-- Metadata rows belong to the user whose client fetched them. TMDB data fetched with one user's token must not
-- reach users without a token, and one user must not be able to overwrite another user's titles.
-- The table is a cache: clients push it again, so existing shared rows are dropped.
TRUNCATE media_metadata_cache;
ALTER TABLE media_metadata_cache DROP CONSTRAINT media_metadata_cache_pkey;
ALTER TABLE media_metadata_cache ADD COLUMN user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE;
ALTER TABLE media_metadata_cache ADD PRIMARY KEY (user_id, tmdb_id, media_type);
