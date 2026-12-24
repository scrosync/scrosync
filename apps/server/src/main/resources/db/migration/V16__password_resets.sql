-- One-time password reset links. Only the SHA-256 of the token is stored.
CREATE TABLE password_resets (
    token_hash CHAR(64) PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX password_resets_user_id ON password_resets (user_id);
