-- One sync per connection at a time, across processes. A claim left behind by a stopped process ends by itself.
-- last_attempt_at drives the schedule, so last_synced_at can mean "last sync that worked".
ALTER TABLE external_connections
    ADD COLUMN last_attempt_at TIMESTAMPTZ,
    ADD COLUMN claimed_until TIMESTAMPTZ;
UPDATE external_connections SET last_attempt_at = last_synced_at;

-- V3 repeated the index from V1.
DROP INDEX external_connections_user;

-- One connection per tracker: two of them would send every play twice. The newest sign-in stays.
UPDATE external_connections c SET last_synced_at = (
    SELECT max(d.last_synced_at) FROM external_connections d WHERE d.user_id = c.user_id AND d.type = c.type)
WHERE c.type IN ('TRAKT', 'SIMKL', 'ANILIST');
DELETE FROM external_connections c USING external_connections newer
WHERE c.user_id = newer.user_id AND c.type = newer.type AND c.type IN ('TRAKT', 'SIMKL', 'ANILIST')
  AND (c.created_at, c.id) < (newer.created_at, newer.id);
CREATE UNIQUE INDEX external_connections_tracker_idx ON external_connections (user_id, type)
    WHERE type IN ('TRAKT', 'SIMKL', 'ANILIST');

-- Trackers use this table too: which play of each title they already have.
ALTER TABLE media_server_pushes ADD COLUMN watched_at TIMESTAMPTZ;

-- Existing tracker connections sent everything up to their last sync. Record it, so nothing is sent a second time.
INSERT INTO media_server_pushes (connection_id, canonical_key, action, pushed_at, watched_at)
SELECT c.id, s.canonical_key, CASE s.status WHEN 'completed' THEN 'WATCHED' ELSE 'PROGRESS' END, c.last_synced_at, s.last_watched_at
FROM external_connections c
JOIN canonical_media_state s ON s.user_id = c.user_id
WHERE c.type IN ('TRAKT', 'SIMKL', 'ANILIST') AND s.last_watched_at <= c.last_synced_at
  AND NOT s.deleted AND s.status IN ('completed', 'in_progress')
ON CONFLICT DO NOTHING;
