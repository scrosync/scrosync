-- Per-connection incremental sync cursor. SIMKL stores the /sync/activities top-level timestamp so
-- subsequent pulls use date_from instead of downloading the whole library on every sync.
ALTER TABLE external_connections ADD COLUMN sync_cursor VARCHAR(128);
