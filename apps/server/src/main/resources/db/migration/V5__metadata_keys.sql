-- Client-sealed metadata API keys (TMDB token, OMDb key). The server stores only ciphertext; the
-- encryption key is derived from the user's passphrase and never leaves the device.
CREATE TABLE user_metadata_keys (
    user_id    UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    sealed     TEXT        NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
