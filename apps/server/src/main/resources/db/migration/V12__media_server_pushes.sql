-- Echo guard for media-server connector pushes. When ScroSync writes watched/unwatched/progress to a server,
-- later connector pulls ignore the server's copy of that same change instead of re-importing it as a new play.
CREATE TABLE media_server_pushes (
    connection_id UUID         NOT NULL REFERENCES external_connections (id) ON DELETE CASCADE,
    canonical_key VARCHAR(128) NOT NULL,
    action        VARCHAR(16)  NOT NULL CHECK (action IN ('WATCHED', 'UNWATCHED', 'PROGRESS')),
    pushed_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (connection_id, canonical_key)
);
