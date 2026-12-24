package com.scrosync.sync;

import com.scrosync.ApiException;
import com.scrosync.catalog.CatalogService;
import com.scrosync.catalog.CatalogService.Mapping;
import com.scrosync.sync.LeaseService.LeaseRelease;
import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Stream;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.SimplePropertySqlParameterSource;
import org.springframework.jdbc.core.namedparam.SqlParameterSource;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Delta sync. Every user write takes the user's user_sync_state row lock and stamps its rows with
 * current_rev + 1, so revisions commit strictly in order and a pull cursor can never skip one.
 */
@Service
public class SyncService {

    static final String MEDIA_TYPES = "movie|series|season|episode";

    // syncRev is server-assigned: ignored on push, filled on pull.

    public record WatchEvent(@NotBlank @Size(max = 64) String clientEventId,
                             @Size(max = 128) String canonicalKey,
                             @Size(max = 32) String provider,
                             @Size(max = 256) String providerItemId,
                             @Size(max = 64) String profileHash,
                             @Pattern(regexp = MEDIA_TYPES) String mediaType,
                             String title,
                             String seriesTitle,
                             Integer season,
                             Integer episode,
                             @NotNull OffsetDateTime watchedAt,
                             @Pattern(regexp = "exact|day_only|unknown") String timestampPrecision,
                             @DecimalMin("0") @DecimalMax("100") Double progressPct,
                             @Pattern(regexp = "in_progress|completed") String status,
                             Integer tmdbId,
                             @Size(max = 16) String imdbId,
                             Integer tvdbId,
                             byte[] encryptedPayload,
                             boolean deleted,
                             @NotNull OffsetDateTime updatedAt,
                             Long syncRev) {}

    public record MediaState(@NotBlank @Size(max = 128) String canonicalKey,
                             @Pattern(regexp = MEDIA_TYPES) String mediaType,
                             Integer tmdbId,
                             @Size(max = 16) String imdbId,
                             Integer tvdbId,
                             Integer season,
                             Integer episode,
                             @Pattern(regexp = "plan_to_watch|in_progress|completed|dropped") String status,
                             @PositiveOrZero int playCount,
                             @DecimalMin("0") @DecimalMax("100") Double maxProgressPct,
                             OffsetDateTime firstWatchedAt,
                             OffsetDateTime lastWatchedAt,
                             @Min(1) @Max(10) Integer userRating,
                             boolean hiddenFromProgress,
                             OffsetDateTime manualOverrideAt,
                             byte[] encryptedNotes,
                             byte[] encryptedPayload,
                             boolean deleted,
                             @NotNull OffsetDateTime updatedAt,
                             Long syncRev) {}

    /** smartFilterJson is a JSON document encoded as a string. */
    public record CustomList(@NotNull UUID id,
                             @Size(max = 100) String slug,
                             @Size(max = 200) String name,
                             String description,
                             boolean isSmart,
                             String smartFilterJson,
                             boolean exposeInStremio,
                             boolean deleted,
                             @NotNull OffsetDateTime updatedAt,
                             Long syncRev) {}

    public record ListItem(@NotNull UUID listId,
                           @NotBlank @Size(max = 128) String canonicalKey,
                           Integer rankOrder,
                           OffsetDateTime addedAt,
                           boolean deleted,
                           @NotNull OffsetDateTime updatedAt,
                           Long syncRev) {}

    public record PushRequest(@NotBlank @Size(max = 64) String deviceId,
                              @Size(max = 500) List<@Valid WatchEvent> watchEvents,
                              @Size(max = 500) List<@Valid MediaState> mediaStates,
                              @Size(max = 100) List<@Valid CustomList> lists,
                              @Size(max = 500) List<@Valid ListItem> listItems,
                              @Size(max = 500) List<@Valid Mapping> mappings,
                              @Valid LeaseRelease releaseLease) {

        public PushRequest {
            watchEvents = Objects.requireNonNullElse(watchEvents, List.of());
            mediaStates = Objects.requireNonNullElse(mediaStates, List.of());
            lists = Objects.requireNonNullElse(lists, List.of());
            listItems = Objects.requireNonNullElse(listItems, List.of());
            mappings = Objects.requireNonNullElse(mappings, List.of());
        }

        /** Rows a Strict E2EE client never sends: there, rows are sealed and list items travel inside their list. */
        boolean hasPlaintext() {
            return watchEvents.stream().anyMatch(e -> e.encryptedPayload() == null)
                    || mediaStates.stream().anyMatch(s -> s.encryptedPayload() == null)
                    || lists.stream().anyMatch(l -> l.description() == null || !l.description().startsWith("e2ee:"))
                    || !listItems.isEmpty();
        }
    }

    /** Apply rows with fromRev < syncRev <= toRev, then pull again from toRev while hasMore. */
    public record PullResponse(long fromRev, long toRev, long currentRev, boolean hasMore,
                               List<WatchEvent> watchEvents, List<MediaState> mediaStates,
                               List<CustomList> lists, List<ListItem> listItems) {}

    private record Window(Long upTo, Long maxRev) {}

    private final JdbcClient db;
    private final Revisions revisions;
    private final LeaseService leases;
    private final CatalogService catalog;

    SyncService(JdbcClient db, Revisions revisions, LeaseService leases, CatalogService catalog) {
        this.db = db;
        this.revisions = revisions;
        this.leases = leases;
        this.catalog = catalog;
    }

    /** Returns the revision now covering this push (unchanged if nothing user-scoped was written). */
    @Transactional
    public long push(UUID userId, PushRequest req) {
        long rev = revisions.next(userId);
        // Read under the lock: a device in the middle of a long push may have missed the switch to Strict E2EE.
        // It learns the new mode at the start of its next sync and sends everything again, sealed.
        if (req.hasPlaintext() && "E2EE".equals(revisions.privacyMode(userId))) throw new ApiException(HttpStatus.CONFLICT, "PRIVACY_MODE_CHANGED");
        int written = 0;
        for (var e : req.watchEvents()) written += db.sql(UPSERT_EVENT).paramSource(params(e, userId, rev)).update();
        for (var s : req.mediaStates()) written += db.sql(UPSERT_STATE).paramSource(params(s, userId, rev)).update();
        settle(db, userId, rev, Stream.concat(req.watchEvents().stream().map(WatchEvent::canonicalKey), req.mediaStates().stream().map(MediaState::canonicalKey)));
        // Lists before items: items reference them.
        for (var l : req.lists()) written += db.sql(UPSERT_LIST).paramSource(params(l, userId, rev)).update();
        for (var i : req.listItems()) written += db.sql(UPSERT_ITEM).paramSource(params(i, userId, rev)).update();
        // One order for everybody: two pushes that lock the same shared rows in different orders would deadlock.
        req.mappings().stream().sorted(Comparator.comparing(Mapping::provider).thenComparing(Mapping::providerItemId)).forEach(catalog::upsert);
        if (req.releaseLease() != null) leases.release(userId, req.deviceId(), req.releaseLease());
        if (written == 0) return rev - 1;
        revisions.commit(userId, rev);
        return rev;
    }

    /**
     * The plays decide what is watched and how often, once one of them is newer than the last manual choice: merging two
     * rows cannot count plays that each device saw alone, or leave out removed ones. Same as settle() in aggregate.ts.
     */
    static void settle(JdbcClient db, UUID userId, long rev, Stream<String> titles) {
        String[] keys = titles.filter(Objects::nonNull).distinct().toArray(String[]::new);
        if (keys.length > 0) db.sql(SETTLE).param("user", userId).param("rev", rev).param("keys", keys).update();
    }

    /**
     * Switching privacy mode drops every synced row: plaintext must not survive a move to E2EE, and ciphertext
     * is useless to the server in Hybrid. Clients notice the new mode and re-push their local copy from rev 0.
     * The KDF salt can be set once and never changed, since changing it would orphan existing ciphertext.
     */
    @Transactional
    public void changePrivacyMode(UUID userId, String mode, byte[] e2eeSalt) {
        long rev = revisions.next(userId);
        boolean changed = !revisions.privacyMode(userId).equals(mode);
        db.sql("UPDATE users SET privacy_mode = :mode, e2ee_salt = COALESCE(e2ee_salt, :salt) WHERE id = :user")
                .param("mode", mode).param("salt", e2eeSalt).param("user", userId).update();
        if (!changed) return;
        db.sql("DELETE FROM watch_events WHERE user_id = :user").param("user", userId).update();
        db.sql("DELETE FROM canonical_media_state WHERE user_id = :user").param("user", userId).update();
        db.sql("DELETE FROM custom_lists WHERE user_id = :user").param("user", userId).update();
        db.sql("DELETE FROM media_metadata_cache WHERE user_id = :user").param("user", userId).update();
        db.sql("DELETE FROM echo_suppressions WHERE user_id = :user").param("user", userId).update();
        // Strict E2EE cannot use server-side connector or tracker credentials. Remove them instead of
        // leaving encrypted secrets at rest that later mode switches could revive.
        if ("E2EE".equals(mode)) {
            db.sql("DELETE FROM external_connections WHERE user_id = :user").param("user", userId).update();
        }
        revisions.commit(userId, rev);
    }

    /**
     * Pages by whole revisions so one revision is never split across pages. REPEATABLE READ gives every query
     * the same snapshot; with serialized writers that snapshot always holds a gap-free prefix of revisions.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PullResponse pull(UUID userId, long sinceRev, int limit) {
        long current = db.sql("SELECT current_rev FROM user_sync_state WHERE user_id = :user")
                .param("user", userId).query(Long.class).single();
        var window = db.sql(WINDOW).param("user", userId).param("since", sinceRev).param("limit", limit)
                .query((rs, row) -> new Window(rs.getObject("up_to", Long.class), rs.getObject("max_rev", Long.class))).single();
        if (window.maxRev() == null) {
            return new PullResponse(sinceRev, Math.max(sinceRev, current), current, false, List.of(), List.of(), List.of(), List.of());
        }
        boolean hasMore = window.upTo() < window.maxRev();
        long to = hasMore ? window.upTo() : current;
        return new PullResponse(sinceRev, to, current, hasMore,
                rows("SELECT * FROM watch_events WHERE user_id = :user AND sync_rev > :since AND sync_rev <= :to ORDER BY sync_rev", WatchEvent.class, userId, sinceRev, to),
                rows("SELECT * FROM canonical_media_state WHERE user_id = :user AND sync_rev > :since AND sync_rev <= :to ORDER BY sync_rev", MediaState.class, userId, sinceRev, to),
                rows("SELECT * FROM custom_lists WHERE user_id = :user AND sync_rev > :since AND sync_rev <= :to ORDER BY sync_rev", CustomList.class, userId, sinceRev, to),
                rows("""
                        SELECT i.* FROM list_items i JOIN custom_lists l ON l.id = i.list_id
                        WHERE l.user_id = :user AND i.sync_rev > :since AND i.sync_rev <= :to ORDER BY i.sync_rev
                        """, ListItem.class, userId, sinceRev, to));
    }

    private <T> List<T> rows(String sql, Class<T> type, UUID userId, long since, long to) {
        return db.sql(sql).param("user", userId).param("since", since).param("to", to).query(type).list();
    }

    /** Record fields as named params, plus :user and :rev. */
    static SqlParameterSource params(Object record, UUID userId, long rev) {
        var extra = new MapSqlParameterSource().addValue("user", userId).addValue("rev", rev);
        var fields = new SimplePropertySqlParameterSource(record);
        return new SqlParameterSource() {
            @Override
            public boolean hasValue(String name) {
                return extra.hasValue(name) || fields.hasValue(name);
            }

            @Override
            public Object getValue(String name) {
                return extra.hasValue(name) ? extra.getValue(name) : fields.getValue(name);
            }
        };
    }

    // Highest revision whose cumulative row count fits the limit; at least one whole revision even if it alone exceeds it.
    private static final String WINDOW = """
            WITH revs AS (
                SELECT sync_rev FROM watch_events WHERE user_id = :user AND sync_rev > :since
                UNION ALL SELECT sync_rev FROM canonical_media_state WHERE user_id = :user AND sync_rev > :since
                UNION ALL SELECT sync_rev FROM custom_lists WHERE user_id = :user AND sync_rev > :since
                UNION ALL SELECT i.sync_rev FROM list_items i JOIN custom_lists l ON l.id = i.list_id
                          WHERE l.user_id = :user AND i.sync_rev > :since
            ), running AS (
                SELECT sync_rev, sum(count(*)) OVER (ORDER BY sync_rev) AS total FROM revs GROUP BY sync_rev
            )
            SELECT COALESCE(max(sync_rev) FILTER (WHERE total <= :limit), min(sync_rev)) AS up_to, max(sync_rev) AS max_rev
            FROM running
            """;

    // Merge rules (spec §7): status lattice, max progress, exact timestamps beat day_only/unknown, LWW tombstones.
    static final String UPSERT_EVENT = """
            INSERT INTO watch_events AS w (id, user_id, client_event_id, canonical_key, provider, provider_item_id, profile_hash, media_type,
                title, series_title, season, episode, watched_at, timestamp_precision, progress_pct, status,
                tmdb_id, imdb_id, tvdb_id, encrypted_payload, deleted, updated_at, sync_rev)
            VALUES (gen_random_uuid(), :user, :clientEventId, :canonicalKey, :provider, :providerItemId, :profileHash, :mediaType,
                :title, :seriesTitle, :season, :episode, :watchedAt, COALESCE(:timestampPrecision, 'exact'), :progressPct, :status,
                :tmdbId, :imdbId, :tvdbId, :encryptedPayload, :deleted, :updatedAt, :rev)
            ON CONFLICT (user_id, client_event_id) DO UPDATE SET
                canonical_key = COALESCE(EXCLUDED.canonical_key, w.canonical_key),
                provider = COALESCE(EXCLUDED.provider, w.provider),
                provider_item_id = COALESCE(EXCLUDED.provider_item_id, w.provider_item_id),
                profile_hash = COALESCE(EXCLUDED.profile_hash, w.profile_hash),
                media_type = COALESCE(EXCLUDED.media_type, w.media_type),
                title = COALESCE(EXCLUDED.title, w.title),
                series_title = COALESCE(EXCLUDED.series_title, w.series_title),
                season = COALESCE(EXCLUDED.season, w.season),
                episode = COALESCE(EXCLUDED.episode, w.episode),
                tmdb_id = COALESCE(EXCLUDED.tmdb_id, w.tmdb_id),
                imdb_id = COALESCE(EXCLUDED.imdb_id, w.imdb_id),
                tvdb_id = COALESCE(EXCLUDED.tvdb_id, w.tvdb_id),
                watched_at = CASE
                    WHEN ss_precision_rank(EXCLUDED.timestamp_precision) > ss_precision_rank(w.timestamp_precision) THEN EXCLUDED.watched_at
                    WHEN ss_precision_rank(EXCLUDED.timestamp_precision) < ss_precision_rank(w.timestamp_precision) THEN w.watched_at
                    ELSE GREATEST(w.watched_at, EXCLUDED.watched_at) END,
                timestamp_precision = CASE
                    WHEN ss_precision_rank(EXCLUDED.timestamp_precision) > ss_precision_rank(w.timestamp_precision) THEN EXCLUDED.timestamp_precision
                    ELSE w.timestamp_precision END,
                progress_pct = GREATEST(w.progress_pct, EXCLUDED.progress_pct),
                status = CASE WHEN ss_status_rank(EXCLUDED.status) > ss_status_rank(w.status) THEN EXCLUDED.status ELSE w.status END,
                encrypted_payload = CASE WHEN EXCLUDED.updated_at >= w.updated_at THEN EXCLUDED.encrypted_payload ELSE w.encrypted_payload END,
                deleted = CASE WHEN EXCLUDED.updated_at >= w.updated_at THEN EXCLUDED.deleted ELSE w.deleted END,
                updated_at = GREATEST(w.updated_at, EXCLUDED.updated_at),
                sync_rev = EXCLUDED.sync_rev
            """;

    // shortcut: rating/hidden/notes use row-level LWW on updated_at. Clients push before they pull, so an edit to one of
    // them can undo a newer edit to another from a second device; move to per-field timestamps if that proves insufficient.
    static final String UPSERT_STATE = """
            INSERT INTO canonical_media_state AS c (user_id, canonical_key, media_type, tmdb_id, imdb_id, tvdb_id, season, episode,
                status, play_count, max_progress_pct, first_watched_at, last_watched_at, user_rating, hidden_from_progress,
                manual_override_at, encrypted_notes, encrypted_payload, deleted, updated_at, sync_rev)
            VALUES (:user, :canonicalKey, :mediaType, :tmdbId, :imdbId, :tvdbId, :season, :episode,
                :status, :playCount, :maxProgressPct, :firstWatchedAt, :lastWatchedAt, :userRating, :hiddenFromProgress,
                :manualOverrideAt, :encryptedNotes, :encryptedPayload, :deleted, :updatedAt, :rev)
            ON CONFLICT (user_id, canonical_key) DO UPDATE SET
                media_type = COALESCE(EXCLUDED.media_type, c.media_type),
                tmdb_id = COALESCE(EXCLUDED.tmdb_id, c.tmdb_id),
                imdb_id = COALESCE(EXCLUDED.imdb_id, c.imdb_id),
                tvdb_id = COALESCE(EXCLUDED.tvdb_id, c.tvdb_id),
                season = COALESCE(EXCLUDED.season, c.season),
                episode = COALESCE(EXCLUDED.episode, c.episode),
                status = CASE ss_override(EXCLUDED.manual_override_at, EXCLUDED.last_watched_at, c.manual_override_at, c.last_watched_at)
                    WHEN 1 THEN EXCLUDED.status
                    WHEN -1 THEN c.status
                    ELSE CASE WHEN ss_status_rank(EXCLUDED.status) > ss_status_rank(c.status) THEN EXCLUDED.status ELSE c.status END END,
                play_count = CASE ss_override(EXCLUDED.manual_override_at, EXCLUDED.last_watched_at, c.manual_override_at, c.last_watched_at)
                    WHEN 1 THEN EXCLUDED.play_count
                    WHEN -1 THEN c.play_count
                    ELSE GREATEST(c.play_count, EXCLUDED.play_count) END,
                max_progress_pct = CASE ss_override(EXCLUDED.manual_override_at, EXCLUDED.last_watched_at, c.manual_override_at, c.last_watched_at)
                    WHEN 1 THEN EXCLUDED.max_progress_pct
                    WHEN -1 THEN c.max_progress_pct
                    ELSE GREATEST(c.max_progress_pct, EXCLUDED.max_progress_pct) END,
                first_watched_at = LEAST(c.first_watched_at, EXCLUDED.first_watched_at),
                last_watched_at = GREATEST(c.last_watched_at, EXCLUDED.last_watched_at),
                manual_override_at = GREATEST(c.manual_override_at, EXCLUDED.manual_override_at),
                user_rating = CASE WHEN EXCLUDED.updated_at >= c.updated_at THEN EXCLUDED.user_rating ELSE c.user_rating END,
                hidden_from_progress = CASE WHEN EXCLUDED.updated_at >= c.updated_at THEN EXCLUDED.hidden_from_progress ELSE c.hidden_from_progress END,
                encrypted_notes = CASE WHEN EXCLUDED.updated_at >= c.updated_at THEN EXCLUDED.encrypted_notes ELSE c.encrypted_notes END,
                encrypted_payload = CASE WHEN EXCLUDED.updated_at >= c.updated_at THEN EXCLUDED.encrypted_payload ELSE c.encrypted_payload END,
                deleted = CASE WHEN EXCLUDED.updated_at >= c.updated_at THEN EXCLUDED.deleted ELSE c.deleted END,
                updated_at = GREATEST(c.updated_at, EXCLUDED.updated_at),
                sync_rev = EXCLUDED.sync_rev
            """;

    private static final String SETTLE = """
            UPDATE canonical_media_state c SET status = p.status, play_count = p.plays, max_progress_pct = p.progress, sync_rev = :rev
            FROM (
                SELECT canonical_key, max(watched_at) AS last_at, count(*) FILTER (WHERE status = 'completed') AS plays,
                       CASE WHEN bool_or(status = 'completed') THEN 'completed' ELSE 'in_progress' END AS status,
                       CASE WHEN bool_or(status = 'completed') THEN 100 ELSE max(progress_pct) END AS progress
                FROM watch_events WHERE user_id = :user AND canonical_key = ANY(:keys) AND NOT deleted
                GROUP BY canonical_key
            ) p
            WHERE c.user_id = :user AND c.canonical_key = p.canonical_key
              AND (c.manual_override_at IS NULL OR p.last_at > c.manual_override_at)
              AND (c.status, c.play_count, c.max_progress_pct) IS DISTINCT FROM (p.status, p.plays, p.progress)
            """;

    // The WHERE on user_id stops one account from rewriting another's list by reusing its id.
    private static final String UPSERT_LIST = """
            INSERT INTO custom_lists AS l (id, user_id, slug, name, description, is_smart, smart_filter_json, expose_in_stremio,
                deleted, updated_at, sync_rev)
            VALUES (:id, :user, :slug, :name, :description, :isSmart, CAST(:smartFilterJson AS jsonb), :exposeInStremio,
                :deleted, :updatedAt, :rev)
            ON CONFLICT (id) DO UPDATE SET
                slug = EXCLUDED.slug, name = EXCLUDED.name, description = EXCLUDED.description, is_smart = EXCLUDED.is_smart,
                smart_filter_json = EXCLUDED.smart_filter_json, expose_in_stremio = EXCLUDED.expose_in_stremio,
                deleted = EXCLUDED.deleted, updated_at = EXCLUDED.updated_at, sync_rev = EXCLUDED.sync_rev
            WHERE l.user_id = EXCLUDED.user_id AND EXCLUDED.updated_at >= l.updated_at
            """;

    private static final String UPSERT_ITEM = """
            INSERT INTO list_items AS i (list_id, canonical_key, rank_order, added_at, deleted, updated_at, sync_rev)
            SELECT :listId, :canonicalKey, :rankOrder, :addedAt, :deleted, :updatedAt, :rev
            WHERE EXISTS (SELECT 1 FROM custom_lists WHERE id = :listId AND user_id = :user)
            ON CONFLICT (list_id, canonical_key) DO UPDATE SET
                rank_order = EXCLUDED.rank_order, added_at = EXCLUDED.added_at, deleted = EXCLUDED.deleted,
                updated_at = EXCLUDED.updated_at, sync_rev = EXCLUDED.sync_rev
            WHERE EXCLUDED.updated_at >= i.updated_at
            """;
}
