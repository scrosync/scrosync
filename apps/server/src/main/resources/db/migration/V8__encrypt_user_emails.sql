-- Store a keyed e-mail lookup hash and encrypted e-mail instead of plaintext.
-- Existing rows are backfilled on startup (EmailBackfill) and their email column is then cleared.
ALTER TABLE users ADD COLUMN email_hash CHAR(64);
ALTER TABLE users ADD COLUMN email_encrypted BYTEA;
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users DROP CONSTRAINT users_email_key;
CREATE UNIQUE INDEX users_email_hash_key ON users (email_hash);
