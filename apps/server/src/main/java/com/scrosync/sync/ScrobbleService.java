package com.scrosync.sync;

import com.scrosync.sync.SyncService.MediaState;
import com.scrosync.sync.SyncService.WatchEvent;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Server-side plays from live scrobblers, media-server webhooks and connector imports. Mirrors the client rules in
 * packages/core/src/aggregate.ts: a stop at >= 80% is a play, plays of one item within 5 minutes are one play, and the
 * canonical state is rebuilt from the item's events without touching user fields (rating, notes, hidden).
 */
@Service
public class ScrobbleService {

    public static final double COMPLETION_THRESHOLD_PCT = 80;
    static final Duration DEDUPE_WINDOW = Duration.ofMinutes(5);
    static final Duration ECHO_TTL = Duration.ofMinutes(2);
    static final Duration SESSION_WINDOW = Duration.ofHours(12);
    /** Progress pings closer than this to the stored session progress are dropped (each write is a sync revision). */
    static final double PROGRESS_STEP_PCT = 5;

    public enum Action { START, PAUSE, STOP, WATCHED, UNWATCHED }

    /** precision: exact (live), unknown (imports that only know "watched at some point"). */
    public record Scrobble(String source, String key, Action action, Double progressPct, OffsetDateTime at, String title, String precision) {
        public Scrobble {
            if (CanonicalKeys.parse(key) == null) throw new IllegalArgumentException("bad canonical key " + key);
            if (at == null) at = OffsetDateTime.now();
            if (precision == null) precision = "exact";
        }

        public static Scrobble live(String source, String key, Action action, Double progressPct, String title) {
            return new Scrobble(source, key, action, progressPct, null, title, null);
        }
    }

    /** status: RECORDED, DEDUPED, THROTTLED, IGNORED_ECHO, IGNORED_E2EE. */
    public record Result(String status, String canonicalKey) {}

    /** Strict E2EE: plays are dropped before anything looks up what they were. */
    public boolean ignores(UUID user) {
        return "E2EE".equals(revisions.privacyMode(user));
    }

    private record Outcome(String status, boolean wrote) {}

    private record Session(String clientEventId, Double progressPct) {}

    private record Aggregate(long plays, long total, OffsetDateTime firstAt, OffsetDateTime lastAt, Double latestProgress) {}

    private final JdbcClient db;
    private final Revisions revisions;

    ScrobbleService(JdbcClient db, Revisions revisions) {
        this.db = db;
        this.revisions = revisions;
    }

    @Transactional
    public Result scrobble(UUID user, Scrobble s) {
        return apply(user, List.of(s)).getFirst();
    }

    /** All scrobbles share one revision (connector imports). */
    @Transactional
    public List<Result> apply(UUID user, List<Scrobble> batch) {
        long rev = revisions.next(user);
        // Strict E2EE: the server must not learn what was watched.
        if (ignores(user)) return batch.stream().map(s -> new Result("IGNORED_E2EE", s.key())).toList();
        Set<String> touched = new LinkedHashSet<>();
        List<Result> results = new ArrayList<>();
        for (var s : batch) {
            var outcome = one(user, rev, s);
            if (outcome.wrote()) touched.add(s.key());
            results.add(new Result(outcome.status(), s.key()));
        }
        for (String key : touched) recompute(user, key, rev);
        if (!touched.isEmpty()) revisions.commit(user, rev);
        return results;
    }

    /** rating null clears it. Plex 0–10 maps directly; LWW like a client edit. */
    @Transactional
    public Result rate(UUID user, String key, Integer rating) {
        long rev = revisions.next(user);
        if (ignores(user)) return new Result("IGNORED_E2EE", key);
        var cur = state(user, key);
        var p = CanonicalKeys.parse(key);
        var next = new MediaState(key, mediaType(p), tmdb(p), imdb(p), tvdb(p), p.season(), p.episode(),
                cur == null ? null : cur.status(), cur == null ? 0 : cur.playCount(), cur == null ? null : cur.maxProgressPct(),
                cur == null ? null : cur.firstWatchedAt(), cur == null ? null : cur.lastWatchedAt(), rating == null ? null : Math.clamp(rating, 1, 10),
                cur != null && cur.hiddenFromProgress(), cur == null ? null : cur.manualOverrideAt(), cur == null ? null : cur.encryptedNotes(),
                null, false, OffsetDateTime.now(), null);
        db.sql(SyncService.UPSERT_STATE).paramSource(SyncService.params(next, user, rev)).update();
        revisions.commit(user, rev);
        return new Result("RECORDED", key);
    }

    /** Stremio library add/remove mirrors the watchlist. Removing only clears a watchlist status, never a watched one. */
    @Transactional
    public Result watchlist(UUID user, String key, boolean add) {
        long rev = revisions.next(user);
        if (ignores(user)) return new Result("IGNORED_E2EE", key);
        var cur = state(user, key);
        if (!add && (cur == null || !"plan_to_watch".equals(cur.status()))) return new Result("UNCHANGED", key);
        if (add && cur != null && cur.status() != null && !cur.deleted()) return new Result("UNCHANGED", key);
        var p = CanonicalKeys.parse(key);
        var now = OffsetDateTime.now();
        var next = new MediaState(key, mediaType(p), tmdb(p), imdb(p), tvdb(p), p.season(), p.episode(), add ? "plan_to_watch" : null,
                cur == null ? 0 : cur.playCount(), cur == null ? null : cur.maxProgressPct(), cur == null ? null : cur.firstWatchedAt(),
                cur == null ? null : cur.lastWatchedAt(), cur == null ? null : cur.userRating(), cur != null && cur.hiddenFromProgress(), now,
                cur == null ? null : cur.encryptedNotes(), null, false, now, null);
        db.sql(SyncService.UPSERT_STATE).paramSource(SyncService.params(next, user, rev)).update();
        revisions.commit(user, rev);
        return new Result("RECORDED", key);
    }

    /** Titles the user explicitly marked unwatched (manual override, no plays), for pushing "unplayed" outward. */
    public java.util.Map<String, OffsetDateTime> manuallyUnwatched(UUID user) {
        var out = new java.util.HashMap<String, OffsetDateTime>();
        db.sql("""
                SELECT canonical_key, manual_override_at FROM canonical_media_state
                WHERE user_id = :user AND NOT deleted AND status IS NULL AND play_count = 0 AND manual_override_at IS NOT NULL
                """).param("user", user).query((rs, i) -> out.put(rs.getString(1), rs.getObject(2, OffsetDateTime.class))).list();
        return out;
    }

    /** Movies and episodes are synced by connectors; episode plays use the latest-wins reconciliation above. */
    private static boolean isMediaServer(String source) {
        return "jellyfin".equals(source) || "emby".equals(source) || "plex".equals(source);
    }

    /** True when the canonical item already has a completed play; used to avoid importing stale resume points. */
    public boolean completed(UUID user, String key) {
        return db.sql("SELECT EXISTS (SELECT 1 FROM watch_events WHERE user_id = :user AND canonical_key = :key AND status = 'completed' AND NOT deleted)")
                .param("user", user).param("key", key).query(Boolean.class).single();
    }

    /** Called right before ScroSync marks an item played on a media server, whose webhook will echo it back. */
    public void suppressEcho(UUID user, String source, String key) {
        db.sql("DELETE FROM echo_suppressions WHERE user_id = :user AND expires_at < now()").param("user", user).update();
        db.sql("""
                INSERT INTO echo_suppressions (user_id, source, canonical_key, expires_at) VALUES (:user, :source, :key, :expires)
                ON CONFLICT (user_id, source, canonical_key) DO UPDATE SET expires_at = EXCLUDED.expires_at
                """).param("user", user).param("source", source).param("key", key)
                .param("expires", OffsetDateTime.now().plus(ECHO_TTL)).update();
    }

    private Outcome one(UUID user, long rev, Scrobble s) {
        boolean echo = db.sql("SELECT EXISTS (SELECT 1 FROM echo_suppressions WHERE user_id = :user AND source = :source AND canonical_key = :key AND expires_at > now())")
                .param("user", user).param("source", s.source()).param("key", s.key()).query(Boolean.class).single();
        if (echo) return new Outcome("IGNORED_ECHO", false);

        boolean completes = s.action() == Action.WATCHED
                || (s.action() == Action.STOP && s.progressPct() != null && s.progressPct() >= COMPLETION_THRESHOLD_PCT);
        if (s.action() == Action.UNWATCHED) {
            unwatch(user, rev, s.key());
            return new Outcome("RECORDED", true);
        }
        var session = openSession(user, s);
        if (!completes) {
            double pct = s.progressPct() == null ? 0 : Math.clamp(s.progressPct(), 0, 100);
            if (session != null && s.action() != Action.STOP && Math.abs(pct - (session.progressPct() == null ? 0 : session.progressPct())) < PROGRESS_STEP_PCT) {
                return new Outcome("THROTTLED", false);
            }
            String id = session != null ? session.clientEventId() : CanonicalKeys.eventId(s.source() + ":progress", s.key(), s.at().toInstant());
            upsertEvent(user, rev, s, id, pct, "in_progress", false);
            return new Outcome("RECORDED", true);
        }
        if (session != null) {
            db.sql("UPDATE watch_events SET deleted = true, updated_at = now(), sync_rev = :rev WHERE user_id = :user AND client_event_id = :id")
                    .param("rev", rev).param("user", user).param("id", session.clientEventId()).update();
        }
        // Episode-level two-way reconciliation across media servers: a platform reporting an older (or equal) play
        // never creates another play; the latest timestamp wins. Movies keep the normal exact-window dedupe.
        if (s.precision().equals("exact") && isMediaServer(s.source())
                && CanonicalKeys.parse(s.key()).isEpisode()) {
            OffsetDateTime latest = db.sql("""
                    SELECT GREATEST(
                        (SELECT max(watched_at) FROM watch_events WHERE user_id = :user AND canonical_key = :key
                            AND status = 'completed' AND NOT deleted),
                        (SELECT last_watched_at FROM canonical_media_state WHERE user_id = :user AND canonical_key = :key
                            AND status = 'completed' AND NOT deleted))
                    """).param("user", user).param("key", s.key())
                    .query(OffsetDateTime.class).optional().orElse(null);
            if (latest != null && !s.at().isAfter(latest)) return new Outcome("DEDUPED", session != null);
        }
        // Live reports dedupe within 5 minutes; imports without a real timestamp only fill gaps and never add plays.
        boolean duplicate = s.precision().equals("exact")
                ? db.sql("""
                        SELECT EXISTS (SELECT 1 FROM watch_events WHERE user_id = :user AND canonical_key = :key AND status = 'completed'
                            AND NOT deleted AND watched_at > :from AND watched_at < :to)
                        """).param("user", user).param("key", s.key())
                        .param("from", s.at().minus(DEDUPE_WINDOW)).param("to", s.at().plus(DEDUPE_WINDOW)).query(Boolean.class).single()
                : db.sql("SELECT EXISTS (SELECT 1 FROM watch_events WHERE user_id = :user AND canonical_key = :key AND status = 'completed' AND NOT deleted)")
                        .param("user", user).param("key", s.key()).query(Boolean.class).single();
        if (duplicate) return new Outcome("DEDUPED", session != null);
        upsertEvent(user, rev, s, CanonicalKeys.eventId(s.source(), s.key(), s.at().toInstant()), 100.0, "completed", false);
        return new Outcome("RECORDED", true);
    }

    private Session openSession(UUID user, Scrobble s) {
        return db.sql("""
                SELECT client_event_id, progress_pct FROM watch_events
                WHERE user_id = :user AND canonical_key = :key AND provider = :source AND status = 'in_progress' AND NOT deleted AND watched_at > :since
                ORDER BY watched_at DESC LIMIT 1
                """).param("user", user).param("key", s.key()).param("source", s.source())
                .param("since", s.at().minus(SESSION_WINDOW))
                .query((rs, row) -> new Session(rs.getString("client_event_id"), rs.getObject("progress_pct", Double.class)))
                .optional().orElse(null);
    }

    private void upsertEvent(UUID user, long rev, Scrobble s, String id, double pct, String status, boolean deleted) {
        var p = CanonicalKeys.parse(s.key());
        var e = new WatchEvent(id, s.key(), s.source(), null, null, mediaType(p), s.title(), null, p.season(), p.episode(),
                s.at(), s.precision(), pct, status, tmdb(p), imdb(p), tvdb(p), null, deleted, OffsetDateTime.now(), null);
        db.sql(SyncService.UPSERT_EVENT).paramSource(SyncService.params(e, user, rev)).update();
    }

    /** Same as Library.markUnwatched: tombstone the plays and pin the state unwatched with a manual override. */
    private void unwatch(UUID user, long rev, String key) {
        db.sql("UPDATE watch_events SET deleted = true, updated_at = now(), sync_rev = :rev WHERE user_id = :user AND canonical_key = :key AND NOT deleted")
                .param("rev", rev).param("user", user).param("key", key).update();
        var cur = state(user, key);
        var p = CanonicalKeys.parse(key);
        var now = OffsetDateTime.now();
        var next = new MediaState(key, mediaType(p), tmdb(p), imdb(p), tvdb(p), p.season(), p.episode(), null, 0, 0.0,
                cur == null ? null : cur.firstWatchedAt(), cur == null ? null : cur.lastWatchedAt(), cur == null ? null : cur.userRating(),
                cur != null && cur.hiddenFromProgress(), now, cur == null ? null : cur.encryptedNotes(), null, false, now, null);
        db.sql(SyncService.UPSERT_STATE).paramSource(SyncService.params(next, user, rev)).update();
    }

    /** deriveState in aggregate.ts. updatedAt stays as stored so a background play cannot outvote a newer rating elsewhere. */
    private void recompute(UUID user, String key, long rev) {
        var agg = db.sql("""
                SELECT count(*) FILTER (WHERE status = 'completed') AS plays, count(*) AS total,
                       min(watched_at) AS first_at, max(watched_at) AS last_at,
                       (array_agg(progress_pct ORDER BY watched_at DESC))[1] AS latest_progress
                FROM watch_events WHERE user_id = :user AND canonical_key = :key AND NOT deleted
                """).param("user", user).param("key", key)
                .query((rs, row) -> new Aggregate(rs.getLong("plays"), rs.getLong("total"),
                        rs.getObject("first_at", OffsetDateTime.class), rs.getObject("last_at", OffsetDateTime.class),
                        rs.getObject("latest_progress", Double.class))).single();
        var cur = state(user, key);
        var p = CanonicalKeys.parse(key);
        String status = agg.plays() > 0 ? "completed" : agg.total() > 0 ? "in_progress" : null;
        var next = new MediaState(key, mediaType(p), tmdb(p), imdb(p), tvdb(p), p.season(), p.episode(), status, (int) agg.plays(),
                agg.plays() > 0 ? Double.valueOf(100) : agg.latestProgress(), agg.firstAt(), agg.lastAt(),
                cur == null ? null : cur.userRating(), cur != null && cur.hiddenFromProgress(), cur == null ? null : cur.manualOverrideAt(),
                cur == null ? null : cur.encryptedNotes(), null, false, cur == null ? OffsetDateTime.now() : cur.updatedAt(), null);
        db.sql(SyncService.UPSERT_STATE).paramSource(SyncService.params(next, user, rev)).update();
    }

    private MediaState state(UUID user, String key) {
        return db.sql("SELECT * FROM canonical_media_state WHERE user_id = :user AND canonical_key = :key")
                .param("user", user).param("key", key).query(MediaState.class).optional().orElse(null);
    }

    private static String mediaType(CanonicalKeys.Parsed p) {
        return p.kind().equals("movie") ? "movie" : p.isEpisode() ? "episode" : "series";
    }

    private static Integer tmdb(CanonicalKeys.Parsed p) {
        return p.scheme().equals("tmdb") ? Integer.valueOf(p.id()) : null;
    }

    private static String imdb(CanonicalKeys.Parsed p) {
        return p.scheme().equals("imdb") ? p.id() : null;
    }

    private static Integer tvdb(CanonicalKeys.Parsed p) {
        return p.scheme().equals("tvdb") ? Integer.valueOf(p.id()) : null;
    }
}
