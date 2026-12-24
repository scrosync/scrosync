package com.scrosync.library;

import com.scrosync.catalog.MetadataService;
import com.scrosync.catalog.MetadataService.Episode;
import com.scrosync.catalog.MetadataService.Metadata;
import com.scrosync.sync.CanonicalKeys;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Server twins of packages/core upnext.ts / calendar.ts / stats, for the Stremio addon and API clients that
 * have no local library. Hybrid mode only: in Strict E2EE the server has nothing readable to compute from.
 */
@Service
public class LibraryService {

    public record UpNext(String showKey, int tmdbId, String imdbId, String title, String posterPath, int season, int episode,
                         String episodeName, String airDate, int watched, int aired, OffsetDateTime lastWatchedAt) {}

    public record CalendarEntry(String date, String kind, String key, String title, Integer season, Integer episode,
                                String episodeName, String posterPath, String imdbId) {}

    public record ProviderStats(long plays, long minutes) {}

    public record Stats(long plays, long movies, long episodes, long minutes, Map<String, ProviderStats> byProvider) {}

    /** A title for catalogs: movie or show key plus display metadata (null when TMDB has nothing). */
    public record Item(String key, String kind, Integer tmdbId, String imdbId, String title, String posterPath, String releaseDate,
                       List<String> genres) {}

    private record StateRow(String canonicalKey, String status, OffsetDateTime lastWatchedAt, boolean hiddenFromProgress) {}

    private record ProviderRow(String provider, long plays, long movies, long minutes) {}

    private final JdbcClient db;
    private final MetadataService metadata;

    LibraryService(JdbcClient db, MetadataService metadata) {
        this.db = db;
        this.metadata = metadata;
    }

    public List<UpNext> upNext(UUID user, LocalDate today) {
        var shows = activeShows(user);
        List<UpNext> out = new ArrayList<>();
        for (var e : shows.entrySet()) {
            var p = CanonicalKeys.parse(e.getKey());
            var meta = metadata.get(user, Integer.parseInt(p.id()), "tv");
            if (meta.isEmpty()) continue;
            Set<String> watched = e.getValue().watched;
            List<Episode> aired = meta.get().episodes().stream()
                    .filter(ep -> ep.season() > 0 && ep.airDate() != null && ep.airDate().compareTo(today.toString()) <= 0)
                    .sorted(EPISODE_ORDER).toList();
            Episode last = null;
            int watchedCount = 0;
            for (var ep : aired) if (watched.contains(ep.season() + ":" + ep.episode())) { last = ep; watchedCount++; }
            if (last == null) continue;
            Episode lastWatched = last;
            var next = aired.stream().filter(ep -> EPISODE_ORDER.compare(ep, lastWatched) > 0 && !watched.contains(ep.season() + ":" + ep.episode())).findFirst();
            if (next.isEmpty()) continue;
            var m = meta.get();
            out.add(new UpNext(e.getKey(), m.tmdbId(), m.imdbId(), m.title(), m.posterPath(), next.get().season(), next.get().episode(),
                    next.get().name(), next.get().airDate(), watchedCount, aired.size(), e.getValue().lastWatchedAt));
        }
        out.sort(Comparator.comparing(UpNext::lastWatchedAt, Comparator.nullsLast(Comparator.reverseOrder())));
        return out;
    }

    public List<CalendarEntry> calendar(UUID user, LocalDate today, int days) {
        String from = today.toString(), to = today.plusDays(days).toString();
        List<CalendarEntry> out = new ArrayList<>();
        for (String showKey : activeShows(user).keySet()) {
            var meta = metadata.get(user, Integer.parseInt(CanonicalKeys.parse(showKey).id()), "tv");
            if (meta.isEmpty()) continue;
            for (var ep : meta.get().episodes()) {
                if (ep.season() == 0 || ep.airDate() == null || ep.airDate().compareTo(from) < 0 || ep.airDate().compareTo(to) > 0) continue;
                out.add(new CalendarEntry(ep.airDate(), "episode", showKey + ":s" + ep.season() + ":e" + ep.episode(), meta.get().title(),
                        ep.season(), ep.episode(), ep.name(), meta.get().posterPath(), meta.get().imdbId()));
            }
        }
        for (var item : watchlist(user, "movie")) {
            if (item.releaseDate() == null || item.releaseDate().compareTo(from) < 0 || item.releaseDate().compareTo(to) > 0) continue;
            out.add(new CalendarEntry(item.releaseDate(), "movie", item.key(), item.title(), null, null, null, item.posterPath(), item.imdbId()));
        }
        out.sort(Comparator.comparing(CalendarEntry::date).thenComparing(c -> String.valueOf(c.title())));
        return out;
    }

    /** kind: movie or show. Most recently changed first. */
    public List<Item> watchlist(UUID user, String kind) {
        var keys = db.sql("""
                SELECT canonical_key FROM canonical_media_state
                WHERE user_id = :user AND NOT deleted AND status = 'plan_to_watch' AND canonical_key LIKE :prefix AND canonical_key NOT LIKE '%:s%:e%'
                ORDER BY updated_at DESC
                """).param("user", user).param("prefix", kind + ":%").query(String.class).list();
        return keys.stream().map(k -> item(user, k)).toList();
    }

    /** In-progress titles (episodes folded into their show), most recently watched first. */
    public List<Item> continueWatching(UUID user, String kind) {
        var keys = db.sql("""
                SELECT k FROM (
                    SELECT regexp_replace(canonical_key, ':s\\d+:e\\d+$', '') AS k, max(last_watched_at) AS at
                    FROM canonical_media_state WHERE user_id = :user AND NOT deleted AND status = 'in_progress' AND canonical_key LIKE :prefix
                    GROUP BY 1) t
                ORDER BY at DESC NULLS LAST
                """).param("user", user).param("prefix", kind + ":%").query(String.class).list();
        return keys.stream().map(k -> item(user, k)).toList();
    }

    /** Items of a list the user exposed in Stremio, in rank order. Empty if the list is not exposed. */
    public Optional<List<Item>> exposedList(UUID user, UUID listId) {
        boolean exposed = db.sql("SELECT EXISTS (SELECT 1 FROM custom_lists WHERE id = :id AND user_id = :user AND expose_in_stremio AND NOT deleted)")
                .param("id", listId).param("user", user).query(Boolean.class).single();
        if (!exposed) return Optional.empty();
        var keys = db.sql("SELECT canonical_key FROM list_items WHERE list_id = :id AND NOT deleted ORDER BY rank_order NULLS LAST, added_at")
                .param("id", listId).query(String.class).list();
        return Optional.of(keys.stream().map(k -> item(user, k)).toList());
    }

    public Stats stats(UUID user, Integer year) {
        var rows = db.sql("""
                SELECT COALESCE(e.provider, 'unknown') AS provider, count(*) AS plays,
                       count(*) FILTER (WHERE e.canonical_key LIKE 'movie:%') AS movies,
                       sum(COALESCE(m.runtime_mins, CASE WHEN e.canonical_key LIKE 'movie:%' THEN 110 ELSE 45 END)) AS minutes
                FROM watch_events e
                LEFT JOIN media_metadata_cache m
                    ON m.user_id = e.user_id AND split_part(e.canonical_key, ':', 2) = 'tmdb'
                   AND m.tmdb_id = CASE WHEN split_part(e.canonical_key, ':', 2) = 'tmdb' THEN split_part(e.canonical_key, ':', 3)::int END
                   AND m.media_type = CASE WHEN e.canonical_key LIKE 'movie:%' THEN 'movie' ELSE 'tv' END
                WHERE e.user_id = :user AND NOT e.deleted AND e.status = 'completed'
                  AND (CAST(:year AS int) IS NULL OR extract(year FROM e.watched_at) = :year)
                GROUP BY 1
                """).param("user", user).param("year", year)
                .query((rs, row) -> new ProviderRow(rs.getString("provider"), rs.getLong("plays"),
                        rs.getLong("movies"), rs.getLong("minutes"))).list();
        Map<String, ProviderStats> byProvider = new LinkedHashMap<>();
        long plays = 0, movies = 0, minutes = 0;
        for (var r : rows) {
            byProvider.put(r.provider(), new ProviderStats(r.plays(), r.minutes()));
            plays += r.plays();
            movies += r.movies();
            minutes += r.minutes();
        }
        return new Stats(plays, movies, plays - movies, minutes, byProvider);
    }

    public Item item(UUID user, String key) {
        var p = CanonicalKeys.parse(key);
        Optional<Metadata> meta = p != null && p.scheme().equals("tmdb") ? metadata.get(user, Integer.parseInt(p.id()), p.kind().equals("movie") ? "movie" : "tv") : Optional.empty();
        String kind = p == null ? "movie" : p.kind();
        return meta.map(m -> new Item(key, kind, m.tmdbId(), m.imdbId(), m.title(), m.posterPath(), m.releaseDate(), m.genres()))
                // This user has not synced metadata for the title: the ids in the key still give Stremio a usable id.
                .orElseGet(() -> new Item(key, kind, p != null && p.scheme().equals("tmdb") ? Integer.valueOf(p.id()) : null,
                        p != null && p.scheme().equals("imdb") ? p.id() : null, null, null, null, List.of()));
    }

    private static final Comparator<Episode> EPISODE_ORDER = Comparator.comparingInt(Episode::season).thenComparingInt(Episode::episode);

    private static final class Show {
        final Set<String> watched = new HashSet<>();
        OffsetDateTime lastWatchedAt;
    }

    /** Shows with a completed episode that the user has not hidden from progress or dropped (TMDB-keyed only). */
    private Map<String, Show> activeShows(UUID user) {
        var rows = db.sql("""
                SELECT canonical_key, status, last_watched_at, hidden_from_progress FROM canonical_media_state
                WHERE user_id = :user AND NOT deleted AND canonical_key LIKE 'show:tmdb:%'
                """).param("user", user)
                .query((rs, row) -> new StateRow(rs.getString("canonical_key"), rs.getString("status"),
                        rs.getObject("last_watched_at", OffsetDateTime.class), rs.getBoolean("hidden_from_progress"))).list();
        Map<String, Show> shows = new HashMap<>();
        Set<String> blocked = new HashSet<>();
        for (var r : rows) {
            var p = CanonicalKeys.parse(r.canonicalKey());
            if (p == null) continue;
            if (!p.isEpisode()) {
                if (r.hiddenFromProgress() || "dropped".equals(r.status())) blocked.add(r.canonicalKey());
                continue;
            }
            if (!"completed".equals(r.status())) continue;
            var show = shows.computeIfAbsent(p.showKey(), k -> new Show());
            show.watched.add(p.season() + ":" + p.episode());
            if (r.lastWatchedAt() != null && (show.lastWatchedAt == null || r.lastWatchedAt().isAfter(show.lastWatchedAt))) show.lastWatchedAt = r.lastWatchedAt();
        }
        blocked.forEach(shows::remove);
        return shows;
    }
}
