-- Resets and account deletion find a user's refresh tokens without scanning the table; expired ones are purged hourly.
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_expires_idx ON refresh_tokens (expires_at);

-- Set by a password reset. Access tokens carry the value they were issued under, so older ones can be refused.
ALTER TABLE users ADD COLUMN password_changed_at TIMESTAMPTZ;
CREATE INDEX users_password_changed_idx ON users (password_changed_at) WHERE password_changed_at IS NOT NULL;
