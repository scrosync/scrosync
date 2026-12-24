package com.scrosync.sync;

import com.scrosync.sync.SyncService.MediaState;
import com.scrosync.sync.SyncService.WatchEvent;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Server-side plays from live scrobblers, media-server webhooks and connector imports. Mirrors the client rules in
 * packages/core/src/aggregate.ts: a stop at >= 80% is a play, plays of one item within 5 minutes are one play, and the
 * canonical state is rebuilt from the item's events without touching user fields (rating, notes, hidden). A live source
 * that reports the end of one viewing again within 12 hours does not add another play.
 */
@Service
public class ScrobbleService {

    public static final double COMPLETION_THRESHOLD_PCT = 80;
    static final Duration DEDUPE_WINDOW = Duration.ofMinutes(5);
    static final Duration ECHO_TTL = Duration.ofMinutes(2);
    static final Duration SESSION_WINDOW = Duration.ofHours(12);
    /** Progress pings closer than this to the stored session progress are dropped (each write is a sync revision). */
    static final double PROGRESS_STEP_PCT = 5;
    /** Plays per transaction and revision of an import: keeps the revision lock short and pull pages near their limit. */
    static final int IMPORT_CHUNK = 200;

    public enum Action { START, PAUSE, STOP, WATCHED, UNWATCHED }

    /** precision: exact (live), unknown (imports that only know "watched at some point"). */
    public record Scrobble(String source, String key, Action action, Double progressPct, OffsetDateTime at, String title, String precision) {
        public Scrobble {
            if (CanonicalKeys.parse(key) == null) throw new IllegalArgumentException("bad canonical key " + key);
            if (precision == null) precision = "exact";
            var now = OffsetDateTime.now();
            if (at == null) {
                at = now;
            } else if (at.isAfter(now.plusDays(1))) {
                // A server with a wrong clock: a play dated years ahead would outrank every later play and unwatch.
                at = now;
                precision = "unknown";
            }
            // As Postgres stores it, so a report compares equal to its own stored row.
            at = at.truncatedTo(ChronoUnit.MICROS);
        }

        public static Scrobble live(String source, String key, Action action, Double progressPct, String title) {
            return new Scrobble(source, key, action, progressPct, null, title, null);
        }
    }

    /** status: RECORDED, DEDUPED, THROTTLED, IGNORED_ECHO, IGNORED_E2EE, IGNORED_UNWATCHED. */
    public record Result(String status, String canonicalKey) {}

    /** Strict E2EE: plays are dropped before anything looks up what they were. */
    public boolean ignores(UUID user) {
        return "E2EE".equals(revisions.privacyMode(user));
    }

    private enum Write { NONE, PROGRESS, PLAY, UNWATCH, CLOSE_SESSION }

    /** What one report does. session: the open session it continues or closes, if any. */
    private record Plan(String status, Write write, Event session) {}

    private record Event(String id, String source, String status, OffsetDateTime at, Double progressPct, boolean deleted) {
        boolean isPlay() {
            return "completed".equals(status) && !deleted;
        }
    }

    /** Everything stored that decides what a report of one title does. echoes: sources whose reports are ignored now. */
    private record Stored(List<Event> events, MediaState state, Set<String> echoes) {
        boolean playedBetween(OffsetDateTime from, OffsetDateTime to) {
            return events.stream().anyMatch(e -> e.isPlay() && e.at().isAfter(from) && e.at().isBefore(to));
        }

        boolean playedBetween(String source, OffsetDateTime from, OffsetDateTime to) {
            return events.stream().anyMatch(e -> e.isPlay() && source.equals(e.source()) && e.at().isAfter(from) && e.at().isBefore(to));
        }
    }

    private record Aggregate(long plays, long total, OffsetDateTime firstAt, OffsetDateTime lastAt, Double latestProgress) {}

    private static final Aggregate NO_EVENTS = new Aggregate(0, 0, null, null, null);

    private final JdbcClient db;
    private final Revisions revisions;
    private final TransactionTemplate tx;

    ScrobbleService(JdbcClient db, Revisions revisions, TransactionTemplate tx) {
        this.db = db;
        this.revisions = revisions;
        this.tx = tx;
    }

    /** One live report from a player or a webhook. */
    public Result scrobble(UUID user, Scrobble s) {
        return process(user, List.of(s), true).getFirst();
    }

    /**
     * Connector imports: usually the whole library again, so reports that change nothing are dropped before the revision
     * lock is taken. The rest is committed in chunks with one revision each; a failure keeps the chunks already done.
     */
    public List<Result> apply(UUID user, List<Scrobble> batch) {
        return process(user, batch, false);
    }

    private List<Result> process(UUID user, List<Scrobble> batch, boolean live) {
        var results = new Result[batch.size()];
        List<Integer> todo = new ArrayList<>();
        // Strict E2EE: the server must not learn what was watched.
        if (ignores(user)) {
            Arrays.setAll(results, i -> new Result("IGNORED_E2EE", batch.get(i).key()));
            return List.of(results);
        }
        var stored = stored(user, batch.stream().map(Scrobble::key).toList());
        Set<String> changing = new HashSet<>();
        for (int i = 0; i < results.length; i++) {
            var s = batch.get(i);
            var plan = plan(s, stored.get(s.key()), live);
            // A second report of a title that changes must be judged after that change.
            if (plan.write() != Write.NONE || changing.contains(s.key())) {
                changing.add(s.key());
                todo.add(i);
            } else {
                results[i] = new Result(plan.status(), s.key());
            }
        }
        for (int from = 0; from < todo.size(); from += IMPORT_CHUNK) {
            var chunk = todo.subList(from, Math.min(from + IMPORT_CHUNK, todo.size()));
            tx.executeWithoutResult(t -> write(user, batch, chunk, live, results));
        }
        return List.of(results);
    }

    /** Decides again under the revision lock, now that nothing else can change the user's rows, and writes. */
    private void write(UUID user, List<Scrobble> batch, List<Integer> chunk, boolean live, Result[] results) {
        long rev = revisions.next(user);
        if (ignores(user)) {
            for (int i : chunk) results[i] = new Result("IGNORED_E2EE", batch.get(i).key());
            return;
        }
        var stored = stored(user, chunk.stream().map(i -> batch.get(i).key()).toList());
        Set<String> touched = new LinkedHashSet<>();
        for (int i : chunk) {
            var s = batch.get(i);
            if (touched.contains(s.key())) stored.putAll(stored(user, List.of(s.key())));
            var plan = plan(s, stored.get(s.key()), live);
            if (plan.write() != Write.NONE) {
                execute(user, rev, s, plan);
                touched.add(s.key());
            }
            results[i] = new Result(plan.status(), s.key());
        }
        if (touched.isEmpty()) return;
        recompute(user, touched, rev);
        revisions.commit(user, rev);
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
        var now = overrideTime(cur);
        var next = new MediaState(key, mediaType(p), tmdb(p), imdb(p), tvdb(p), p.season(), p.episode(), add ? "plan_to_watch" : null,
                cur == null ? 0 : cur.playCount(), cur == null ? null : cur.maxProgressPct(), cur == null ? null : cur.firstWatchedAt(),
                cur == null ? null : cur.lastWatchedAt(), cur == null ? null : cur.userRating(), cur != null && cur.hiddenFromProgress(), now,
                cur == null ? null : cur.encryptedNotes(), null, false, now, null);
        db.sql(SyncService.UPSERT_STATE).paramSource(SyncService.params(next, user, rev)).update();
        revisions.commit(user, rev);
        return new Result("RECORDED", key);
    }

    /**
     * Titles whose plays the user removed, for pushing "unplayed" outward. Taking a title off the watchlist or undoing a
     * mark made a moment ago leaves the same state, but says nothing about plays elsewhere.
     */
    public java.util.Map<String, OffsetDateTime> manuallyUnwatched(UUID user) {
        var out = new java.util.HashMap<String, OffsetDateTime>();
        db.sql("""
                SELECT canonical_key, manual_override_at FROM canonical_media_state
                WHERE user_id = :user AND NOT deleted AND status IS NULL AND play_count = 0 AND manual_override_at IS NOT NULL
                  AND EXISTS (SELECT 1 FROM watch_events e WHERE e.user_id = :user AND e.canonical_key = canonical_media_state.canonical_key AND e.deleted
                              AND NOT (e.provider = 'manual' AND e.watched_at > manual_override_at - interval '1 minute'))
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

    private static Plan plan(Scrobble s, Stored stored, boolean live) {
        if (stored.echoes().contains(s.source())) return new Plan("IGNORED_ECHO", Write.NONE, null);
        if (s.action() == Action.UNWATCHED) return new Plan("RECORDED", Write.UNWATCH, null);

        boolean exact = s.precision().equals("exact");
        double pct = s.progressPct() == null ? 0 : Math.clamp(s.progressPct(), 0, 100);
        boolean completes = s.action() == Action.WATCHED
                || (s.action() == Action.STOP && s.progressPct() != null && s.progressPct() >= COMPLETION_THRESHOLD_PCT);
        // An import without a real timestamp cannot age out of the session it reported before.
        var since = exact ? s.at().minus(SESSION_WINDOW) : OffsetDateTime.MIN;
        var session = stored.events().stream()
                .filter(e -> "in_progress".equals(e.status()) && !e.deleted() && s.source().equals(e.source()) && e.at().isAfter(since))
                .max(Comparator.comparing(Event::at)).orElse(null);

        // One viewing can report its end more than once: "watched" at 85% and "stop" in the credits, or stopped at 85%
        // and finished an hour later. Only a report from before the end, which opens a session, starts another play.
        // Plex drops the position once an item counts as watched, so an unknown position is the end unless playback starts.
        boolean atEnd = completes || pct >= COMPLETION_THRESHOLD_PCT || (s.progressPct() == null && s.action() != Action.START);
        if (live && atEnd && session == null && stored.playedBetween(s.source(), s.at().minus(SESSION_WINDOW), OffsetDateTime.MAX)) {
            return new Plan("DEDUPED", Write.NONE, null);
        }
        if (!completes) {
            if (session != null && s.action() != Action.STOP) {
                double gain = pct - (session.progressPct() == null ? 0 : session.progressPct());
                // Stored progress never goes down, so an older or undated lower position has nothing to add.
                boolean stale = !live && gain < 0 && (!exact || !s.at().isAfter(session.at()));
                if (stale || Math.abs(gain) < PROGRESS_STEP_PCT) return new Plan("THROTTLED", Write.NONE, null);
            }
            return !live && unwatchedSince(s, stored) ? new Plan("IGNORED_UNWATCHED", Write.NONE, null) : new Plan("RECORDED", Write.PROGRESS, session);
        }
        if (isKnownPlay(s, stored, exact, live)) return new Plan("DEDUPED", session == null ? Write.NONE : Write.CLOSE_SESSION, session);
        if (!live && unwatchedSince(s, stored)) return new Plan("IGNORED_UNWATCHED", Write.NONE, null);
        return new Plan("RECORDED", Write.PLAY, session);
    }

    private static boolean isKnownPlay(Scrobble s, Stored stored, boolean exact, boolean live) {
        // Reports dedupe within 5 minutes; imports without a real timestamp only fill gaps and never add plays.
        if (!exact) return stored.events().stream().anyMatch(Event::isPlay);
        // Episode-level two-way reconciliation across media servers: a platform reporting an older (or equal) play
        // never creates another play; the latest timestamp wins. Movies keep the normal exact-window dedupe.
        if (isMediaServer(s.source()) && CanonicalKeys.parse(s.key()).isEpisode()) {
            if (stored.events().stream().anyMatch(e -> e.isPlay() && !s.at().isAfter(e.at()))) return true;
            var state = stored.state();
            if (state != null && "completed".equals(state.status()) && !state.deleted() && state.lastWatchedAt() != null
                    && !s.at().isAfter(state.lastWatchedAt())) return true;
        }
        // A media server may date a play by its start, or minutes after its webhook already reported it as watched.
        return stored.playedBetween(s.at().minus(DEDUPE_WINDOW), s.at().plus(DEDUPE_WINDOW))
                || (!live && isMediaServer(s.source()) && stored.playedBetween(s.source(), s.at().minus(SESSION_WINDOW), s.at().plus(SESSION_WINDOW)));
    }

    /** True for an imported report from before the user unwatched the title: the other service still has it, the user removed it. */
    private static boolean unwatchedSince(Scrobble s, Stored stored) {
        var state = stored.state();
        if (state == null || state.manualOverrideAt() == null) return false;
        // Unknown precision holds no time for this item (now, or that of the whole show); only Stremio dates its films.
        boolean dated = s.precision().equals("exact") || (s.source().equals("stremio") && s.key().startsWith("movie:"));
        // Watchlisted and dropped titles, and a mark undone right away, carry an override too, but older plays are still
        // history. Only the report of the undone mark itself, from a tracker that got it before the undo, stays away.
        boolean removed = stored.events().stream().anyMatch(e -> e.deleted() && (state.status() == null || "completed".equals(e.status()))
                && !("manual".equals(e.source()) && e.at().isAfter(state.manualOverrideAt().minusMinutes(1))
                        && (!dated || s.at().isBefore(e.at().minus(DEDUPE_WINDOW)))));
        return removed && (!dated || !s.at().isAfter(state.manualOverrideAt()));
    }

    private void execute(UUID user, long rev, Scrobble s, Plan plan) {
        var session = plan.session();
        switch (plan.write()) {
            case UNWATCH -> unwatch(user, rev, s.key());
            case PROGRESS -> upsertEvent(user, rev, s, session != null ? session.id() : CanonicalKeys.eventId(s.source() + ":progress", s.key(), s.at().toInstant()),
                    s.progressPct() == null ? 0 : Math.clamp(s.progressPct(), 0, 100), "in_progress", false);
            default -> {
                if (session != null) {
                    db.sql("UPDATE watch_events SET deleted = true, updated_at = now(), sync_rev = :rev WHERE user_id = :user AND client_event_id = :id")
                            .param("rev", rev).param("user", user).param("id", session.id()).update();
                }
                if (plan.write() == Write.PLAY) upsertEvent(user, rev, s, CanonicalKeys.eventId(s.source(), s.key(), s.at().toInstant()), 100.0, "completed", false);
            }
        }
    }

    private Map<String, Stored> stored(UUID user, List<String> titles) {
        String[] keys = titles.stream().distinct().toArray(String[]::new);
        var states = states(user, keys);
        Map<String, Stored> out = new HashMap<>();
        for (String key : keys) out.put(key, new Stored(new ArrayList<>(), states.get(key), new HashSet<>()));
        db.sql("""
                SELECT canonical_key, client_event_id, provider, status, watched_at, progress_pct, deleted FROM watch_events
                WHERE user_id = :user AND canonical_key = ANY(:keys)
                """).param("user", user).param("keys", keys)
                .query(rs -> {
                    out.get(rs.getString("canonical_key")).events().add(new Event(rs.getString("client_event_id"), rs.getString("provider"), rs.getString("status"),
                            rs.getObject("watched_at", OffsetDateTime.class), rs.getObject("progress_pct", Double.class), rs.getBoolean("deleted")));
                });
        db.sql("SELECT canonical_key, source FROM echo_suppressions WHERE user_id = :user AND canonical_key = ANY(:keys) AND expires_at > now()")
                .param("user", user).param("keys", keys)
                .query(rs -> { out.get(rs.getString("canonical_key")).echoes().add(rs.getString("source")); });
        return out;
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
        var now = overrideTime(cur);
        var next = new MediaState(key, mediaType(p), tmdb(p), imdb(p), tvdb(p), p.season(), p.episode(), null, 0, 0.0,
                cur == null ? null : cur.firstWatchedAt(), cur == null ? null : cur.lastWatchedAt(), cur == null ? null : cur.userRating(),
                cur != null && cur.hiddenFromProgress(), now, cur == null ? null : cur.encryptedNotes(), null, false, now, null);
        db.sql(SyncService.UPSERT_STATE).paramSource(SyncService.params(next, user, rev)).update();
    }

    /** deriveState in aggregate.ts. updatedAt stays as stored so a background play cannot outvote a newer rating elsewhere. */
    private void recompute(UUID user, Set<String> touched, long rev) {
        String[] keys = touched.toArray(String[]::new);
        Map<String, Aggregate> aggregates = new HashMap<>();
        db.sql("""
                SELECT canonical_key, count(*) FILTER (WHERE status = 'completed') AS plays, count(*) AS total,
                       min(watched_at) AS first_at, max(watched_at) AS last_at,
                       (array_agg(progress_pct ORDER BY watched_at DESC))[1] AS latest_progress
                FROM watch_events WHERE user_id = :user AND canonical_key = ANY(:keys) AND NOT deleted
                GROUP BY canonical_key
                """).param("user", user).param("keys", keys)
                .query(rs -> {
                    aggregates.put(rs.getString("canonical_key"), new Aggregate(rs.getLong("plays"), rs.getLong("total"),
                            rs.getObject("first_at", OffsetDateTime.class), rs.getObject("last_at", OffsetDateTime.class),
                            rs.getObject("latest_progress", Double.class)));
                });
        var states = states(user, keys);
        for (String key : keys) {
            var agg = aggregates.getOrDefault(key, NO_EVENTS);
            var cur = states.get(key);
            var p = CanonicalKeys.parse(key);
            String status = agg.plays() > 0 ? "completed" : agg.total() > 0 ? "in_progress" : null;
            var next = new MediaState(key, mediaType(p), tmdb(p), imdb(p), tvdb(p), p.season(), p.episode(), status, (int) agg.plays(),
                    agg.plays() > 0 ? Double.valueOf(100) : agg.latestProgress(), agg.firstAt(), agg.lastAt(),
                    cur == null ? null : cur.userRating(), cur != null && cur.hiddenFromProgress(), cur == null ? null : cur.manualOverrideAt(),
                    cur == null ? null : cur.encryptedNotes(), null, false, cur == null ? OffsetDateTime.now() : cur.updatedAt(), null);
            db.sql(SyncService.UPSERT_STATE).paramSource(SyncService.params(next, user, rev)).update();
        }
        SyncService.settle(db, user, rev, touched.stream());
    }

    /** A manual choice counts from after the last play, which can be dated tomorrow in UTC when only its day is known. */
    private static OffsetDateTime overrideTime(MediaState cur) {
        var now = OffsetDateTime.now();
        return cur == null || cur.lastWatchedAt() == null || cur.lastWatchedAt().isBefore(now) ? now : cur.lastWatchedAt().plusNanos(1_000_000);
    }

    private MediaState state(UUID user, String key) {
        return states(user, key).get(key);
    }

    private Map<String, MediaState> states(UUID user, String... keys) {
        return db.sql("SELECT * FROM canonical_media_state WHERE user_id = :user AND canonical_key = ANY(:keys)")
                .param("user", user).param("keys", keys).query(MediaState.class).list().stream()
                .collect(Collectors.toMap(MediaState::canonicalKey, Function.identity()));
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
