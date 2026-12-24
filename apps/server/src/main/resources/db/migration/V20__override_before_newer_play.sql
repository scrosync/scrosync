-- As ss_override in V1, but a newer manual edit no longer wins over activity from after it: the order in which two
-- devices sync must not decide. Mirrors overrideOwner in packages/core/src/merge.ts.
CREATE FUNCTION ss_override(in_override TIMESTAMPTZ, in_last_watched TIMESTAMPTZ, cur_override TIMESTAMPTZ, cur_last_watched TIMESTAMPTZ)
    RETURNS INT IMMUTABLE LANGUAGE sql AS $$
    SELECT CASE
        WHEN in_override > COALESCE(cur_override, '-infinity') THEN CASE WHEN cur_last_watched > in_override THEN 0 ELSE 1 END
        WHEN cur_override IS NOT NULL AND COALESCE(in_last_watched, '-infinity') <= cur_override THEN -1
        ELSE 0
    END
$$;
