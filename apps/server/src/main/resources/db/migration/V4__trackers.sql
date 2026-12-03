-- Opt-in external trackers (Trakt, SIMKL, AniList): OAuth tokens live encrypted in encrypted_credentials like
-- media-server tokens; StreamSync only pushes completed plays outward to them.
ALTER TABLE external_connections DROP CONSTRAINT external_connections_type;
ALTER TABLE external_connections
    ADD CONSTRAINT external_connections_type CHECK (type IN ('JELLYFIN', 'EMBY', 'PLEX', 'STREMIO', 'TRAKT', 'SIMKL', 'ANILIST'));
