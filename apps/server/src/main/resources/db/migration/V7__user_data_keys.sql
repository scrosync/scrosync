-- Per-user data-encryption key (DEK), wrapped by the server key ring. Connector credentials are
-- encrypted with the user's DEK so one leaked instance key never exposes every user's tokens.
-- kek_id records which key-ring key wrapped the DEK; the row is lazily re-wrapped on rotation.
CREATE TABLE user_data_keys (
    user_id     UUID        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    wrapped_dek BYTEA       NOT NULL,
    kek_id      VARCHAR(64) NOT NULL,
    dek_version INT         NOT NULL DEFAULT 1,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    rotated_at  TIMESTAMPTZ
);
