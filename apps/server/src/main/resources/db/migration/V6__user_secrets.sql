-- Generic client-sealed secrets (for example a Scrobble API token copy).
-- The server stores only ciphertext; sealed IS NULL is a tombstone propagated across devices.
CREATE TABLE user_secrets (
    user_id    UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name       VARCHAR(64) NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    sealed     TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, name)
);
