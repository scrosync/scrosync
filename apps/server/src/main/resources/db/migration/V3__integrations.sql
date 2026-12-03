-- Media-server echo guard: after StreamSync marks an item played on Jellyfin/Emby/Plex, that server's
-- webhook for the same item is ignored for two minutes so the change does not bounce back as a new play.
CREATE TABLE echo_suppressions (
    user_id       UUID         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    source        VARCHAR(32)  NOT NULL,
    canonical_key VARCHAR(128) NOT NULL,
    expires_at    TIMESTAMPTZ  NOT NULL,
    PRIMARY KEY (user_id, source, canonical_key)
);

ALTER TABLE external_connections
    ADD CONSTRAINT external_connections_type CHECK (type IN ('JELLYFIN', 'EMBY', 'PLEX', 'STREMIO')),
    ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX external_connections_user ON external_connections (user_id);
