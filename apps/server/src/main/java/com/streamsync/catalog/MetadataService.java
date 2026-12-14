package com.streamsync.catalog;

import static com.streamsync.catalog.TmdbClient.integer;
import static com.streamsync.catalog.TmdbClient.text;

import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import com.streamsync.ApiException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Lazily refreshed (24h TTL) TMDB metadata: posters, runtimes, genres, episode air dates. No background crawling.
 * Without a TMDB token, {@link OpenMetadata} (Wikidata + TVmaze) answers instead, keyed by the same TMDB ids.
 */
@Service
public class MetadataService {

    private static final Logger log = LoggerFactory.getLogger(MetadataService.class);
    static final Duration TTL = Duration.ofHours(24);

    public record Episode(int season, int episode, String airDate, String name, Integer runtime) {}

    /** mediaType is TMDB's: movie or tv. episodes is empty for movies. */
    public record Metadata(int tmdbId, String mediaType, String imdbId, Integer tvdbId, String title, String posterPath,
                           Integer runtimeMins, String releaseDate, List<String> genres, List<Episode> episodes,
                           Episode nextEpisode, OffsetDateTime refreshedAt) {}

    private record Row(int tmdbId, String mediaType, String imdbId, Integer tvdbId, String title, String posterPath,
                       Integer runtimeMins, String releaseDate, String genresJson, String seasonsJson, String nextEpisodeJson,
                       OffsetDateTime refreshedAt) {}

    /** A TMDB /find hit for an episode-level external id. */
    public record FoundEpisode(int showTmdbId, int season, int episode) {}

    private final JdbcClient db;
    private final TmdbClient tmdb;
    private final OpenMetadata open;
    private final JsonMapper json;

    MetadataService(JdbcClient db, TmdbClient tmdb, OpenMetadata open, JsonMapper json) {
        this.db = db;
        this.tmdb = tmdb;
        this.open = open;
        this.json = json;
    }

    public Optional<Metadata> get(int tmdbId, String mediaType) {
        var cached = db.sql("""
                SELECT tmdb_id, media_type, imdb_id, tvdb_id, title, poster_path, runtime_mins, release_date::text AS release_date,
                       genres_json::text AS genres_json, seasons_json::text AS seasons_json, next_episode_json::text AS next_episode_json, refreshed_at
                FROM media_metadata_cache WHERE tmdb_id = :id AND media_type = :type
                """).param("id", tmdbId).param("type", mediaType).query(Row.class).optional().map(this::toMetadata);
        boolean fresh = cached.isPresent() && cached.get().refreshedAt().isAfter(OffsetDateTime.now().minus(TTL));
        if (fresh || (!tmdb.enabled() && !open.enabled())) return cached;
        try {
            var metadata = tmdb.enabled() ? Optional.of(mediaType.equals("tv") ? fetchShow(tmdbId) : fetchMovie(tmdbId)) : open.fetch(tmdbId, mediaType);
            if (metadata.isEmpty()) return cached;
            save(metadata.get());
            return metadata;
        } catch (RestClientException e) {
            log.warn("Metadata refresh failed for {}/{}: {}", mediaType, tmdbId, e.getMessage());
            return cached;
        }
    }

    public Optional<JsonNode> search(String query, String type, String language, Integer year) {
        // Open fallback ignores year: TMDB uses it as a filter, the resolver's scoring already weighs it.
        try {
            if (!tmdb.enabled()) return open.enabled() ? Optional.of(open.search(query, type, language)) : Optional.empty();
            var params = new java.util.HashMap<String, String>(Map.of("query", query));
            if (language != null) params.put("language", language);
            if (year != null && !type.equals("multi")) params.put(type.equals("movie") ? "year" : "first_air_date_year", year.toString());
            return Optional.of(tmdb.get("/search/" + type, params));
        } catch (RestClientException e) {
            // Upstream limits or outages are temporary: 503, so the client retries in a later window instead of guessing.
            log.warn("Metadata search failed: {}", e.getMessage());
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "METADATA_UNAVAILABLE");
        }
    }

    /** Maps an episode-level IMDb/TVDB id (as Plex and Emby send) to its show and S/E. */
    public Optional<FoundEpisode> findEpisode(String externalId, String source) {
        if (!tmdb.enabled()) return Optional.empty(); // shortcut: no keyless episode-id lookup (Wikidata rarely has episode items), add one if Plex/Emby users run without TMDB
        try {
            var hits = tmdb.get("/find/" + externalId, Map.of("external_source", source)).path("tv_episode_results");
            if (hits.isEmpty()) return Optional.empty();
            var hit = hits.get(0);
            return Optional.of(new FoundEpisode(hit.get("show_id").asInt(), hit.get("season_number").asInt(), hit.get("episode_number").asInt()));
        } catch (RestClientException e) {
            log.warn("TMDB find failed for {}: {}", externalId, e.getMessage());
            return Optional.empty();
        }
    }

    /** TMDB id of a movie or show by IMDb/TVDB id. */
    public Optional<Integer> findTitle(String externalId, String source, String mediaType) {
        if (!tmdb.enabled() && !open.enabled()) return Optional.empty();
        try {
            if (!tmdb.enabled()) return open.findTitle(externalId, source, mediaType);
            var hits = tmdb.get("/find/" + externalId, Map.of("external_source", source))
                    .path(mediaType.equals("tv") ? "tv_results" : "movie_results");
            return hits.isEmpty() ? Optional.empty() : Optional.of(hits.get(0).get("id").asInt());
        } catch (RestClientException e) {
            log.warn("TMDB find failed for {}: {}", externalId, e.getMessage());
            return Optional.empty();
        }
    }

    private Metadata fetchMovie(int id) {
        var m = tmdb.get("/movie/" + id, Map.of("append_to_response", "external_ids"));
        var ids = m.path("external_ids");
        return new Metadata(id, "movie", text(ids, "imdb_id"), integer(ids, "tvdb_id"), text(m, "title"), text(m, "poster_path"),
                integer(m, "runtime"), text(m, "release_date"), genres(m), List.of(), null, OffsetDateTime.now());
    }

    private Metadata fetchShow(int id) {
        var show = tmdb.get("/tv/" + id, Map.of("append_to_response", "external_ids"));
        List<Integer> seasons = new ArrayList<>();
        show.path("seasons").forEach(s -> seasons.add(s.get("season_number").asInt()));
        List<Episode> episodes = new ArrayList<>();
        // TMDB allows 20 appended sub-requests per call.
        for (int i = 0; i < seasons.size(); i += 20) {
            var chunk = seasons.subList(i, Math.min(i + 20, seasons.size()));
            var appended = String.join(",", chunk.stream().map(n -> "season/" + n).toList());
            var r = tmdb.get("/tv/" + id, Map.of("append_to_response", appended));
            for (int n : chunk) {
                r.path("season/" + n).path("episodes").forEach(e -> episodes.add(new Episode(
                        e.get("season_number").asInt(), e.get("episode_number").asInt(), text(e, "air_date"), text(e, "name"), integer(e, "runtime"))));
            }
        }
        var next = show.path("next_episode_to_air");
        var ids = show.path("external_ids");
        var runTimes = show.path("episode_run_time");
        return new Metadata(id, "tv", text(ids, "imdb_id"), integer(ids, "tvdb_id"), text(show, "name"), text(show, "poster_path"),
                runTimes.isEmpty() ? null : runTimes.get(0).asInt(), text(show, "first_air_date"), genres(show), episodes,
                next.isObject() ? new Episode(next.get("season_number").asInt(), next.get("episode_number").asInt(), text(next, "air_date"), text(next, "name"), integer(next, "runtime")) : null,
                OffsetDateTime.now());
    }

    private static List<String> genres(JsonNode node) {
        List<String> out = new ArrayList<>();
        node.path("genres").forEach(g -> out.add(g.get("name").asString()));
        return out;
    }

    private void save(Metadata m) {
        db.sql("""
                INSERT INTO media_metadata_cache (tmdb_id, media_type, imdb_id, tvdb_id, title, poster_path, runtime_mins, release_date,
                    genres_json, seasons_json, next_episode_json, refreshed_at)
                VALUES (:id, :type, :imdb, :tvdb, :title, :poster, :runtime, CAST(:release AS date),
                    CAST(:genres AS jsonb), CAST(:seasons AS jsonb), CAST(:next AS jsonb), now())
                ON CONFLICT (tmdb_id, media_type) DO UPDATE SET imdb_id = EXCLUDED.imdb_id, tvdb_id = EXCLUDED.tvdb_id,
                    title = EXCLUDED.title, poster_path = EXCLUDED.poster_path, runtime_mins = EXCLUDED.runtime_mins,
                    release_date = EXCLUDED.release_date, genres_json = EXCLUDED.genres_json, seasons_json = EXCLUDED.seasons_json,
                    next_episode_json = EXCLUDED.next_episode_json, refreshed_at = now()
                """)
                .param("id", m.tmdbId()).param("type", m.mediaType()).param("imdb", m.imdbId()).param("tvdb", m.tvdbId())
                .param("title", m.title()).param("poster", m.posterPath()).param("runtime", m.runtimeMins())
                .param("release", m.releaseDate()).param("genres", json.writeValueAsString(m.genres()))
                .param("seasons", json.writeValueAsString(m.episodes()))
                .param("next", m.nextEpisode() == null ? null : json.writeValueAsString(m.nextEpisode()))
                .update();
    }

    private Metadata toMetadata(Row r) {
        return new Metadata(r.tmdbId(), r.mediaType(), r.imdbId(), r.tvdbId(), r.title(), r.posterPath(), r.runtimeMins(), r.releaseDate(),
                r.genresJson() == null ? List.of() : json.readValue(r.genresJson(), new TypeReference<List<String>>() {}),
                r.seasonsJson() == null ? List.of() : json.readValue(r.seasonsJson(), new TypeReference<List<Episode>>() {}),
                r.nextEpisodeJson() == null ? null : json.readValue(r.nextEpisodeJson(), Episode.class),
                r.refreshedAt());
    }
}
