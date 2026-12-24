package com.scrosync.catalog;

import com.scrosync.ApiException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.aot.hint.annotation.RegisterReflectionForBinding;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Title metadata fetched by clients. The server never calls TMDB, Wikidata or TVmaze; clients push what they
 * fetched through POST /api/v1/metadata/cache so server-side views (Stremio, library stats, connectors) can read it.
 * Every row belongs to the user who pushed it: data fetched with one user's TMDB token never reaches another user.
 */
@Service
// Episodes are stored as JSON by hand; the native image keeps record accessors only for types named here.
@RegisterReflectionForBinding({MetadataService.Episode.class, MetadataService.Metadata.class})
public class MetadataService {

    public record Episode(int season, int episode, String airDate, String name, Integer runtime, String stillPath, String overview) {}

    /** mediaType is TMDB's: movie or tv. episodes is empty for movies. */
    public record Metadata(int tmdbId, String mediaType, String imdbId, Integer tvdbId, String title, String posterPath,
                           Integer runtimeMins, String releaseDate, List<String> genres, List<Episode> episodes,
                           Episode nextEpisode, OffsetDateTime refreshedAt) {}

    private record Row(int tmdbId, String mediaType, String imdbId, Integer tvdbId, String title, String posterPath,
                       Integer runtimeMins, String releaseDate, String genresJson, String seasonsJson, String nextEpisodeJson,
                       OffsetDateTime refreshedAt) {}

    private static final int MAX_EPISODES = 2000;
    /** TMDB API terms forbid caching metadata longer than 6 months. */
    private static final String CACHE_MAX_AGE = "180 days";

    private final JdbcClient db;
    private final JsonMapper json;

    MetadataService(JdbcClient db, JsonMapper json) {
        this.db = db;
        this.json = json;
    }

    public Optional<Metadata> get(UUID user, int tmdbId, String mediaType) {
        return Optional.ofNullable(getAll(user, List.of(tmdbId), mediaType).get(tmdbId));
    }

    /** What this user's clients have synced for these titles, by TMDB id; titles without metadata are missing. */
    public Map<Integer, Metadata> getAll(UUID user, Collection<Integer> tmdbIds, String mediaType) {
        if (tmdbIds.isEmpty()) return Map.of();
        return db.sql("""
                SELECT tmdb_id, media_type, imdb_id, tvdb_id, title, poster_path, runtime_mins, release_date::text AS release_date,
                       genres_json::text AS genres_json, seasons_json::text AS seasons_json, next_episode_json::text AS next_episode_json, refreshed_at
                FROM media_metadata_cache
                WHERE user_id = :user AND tmdb_id = ANY(:ids) AND media_type = :type
                  AND refreshed_at > now() - CAST(:maxAge AS interval)
                """).param("user", user).param("ids", tmdbIds.toArray(Integer[]::new)).param("type", mediaType).param("maxAge", CACHE_MAX_AGE)
                .query((rs, row) -> new Row(rs.getInt("tmdb_id"), rs.getString("media_type"), rs.getString("imdb_id"),
                        rs.getObject("tvdb_id", Integer.class), rs.getString("title"), rs.getString("poster_path"),
                        rs.getObject("runtime_mins", Integer.class), rs.getString("release_date"), rs.getString("genres_json"),
                        rs.getString("seasons_json"), rs.getString("next_episode_json"),
                        rs.getObject("refreshed_at", OffsetDateTime.class))).list().stream()
                .collect(Collectors.toMap(Row::tmdbId, this::toMetadata));
    }

    /** Stores metadata this user's client already fetched. Never for Strict E2EE: a device that missed the switch may still push. */
    public void cache(UUID user, JsonNode body) {
        if (body == null || !body.isObject()) throw invalid();
        int tmdbId = requiredInt(body, "tmdbId");
        if (tmdbId <= 0) throw invalid();
        String mediaType = text(body, "mediaType");
        if (!"movie".equals(mediaType) && !"tv".equals(mediaType)) throw invalid();
        String imdbId = text(body, "imdbId");
        if (imdbId != null && imdbId.length() > 16) throw invalid();
        String releaseDate = text(body, "releaseDate");
        if (releaseDate != null && releaseDate.length() > 10) throw invalid();
        String title = text(body, "title");
        if (title != null && title.length() > 1000) throw invalid();
        var genres = new ArrayList<String>();
        var genreNode = body.path("genres");
        if (genreNode.isArray()) genreNode.forEach(g -> { if (genres.size() < 50 && g.isString()) genres.add(g.asString()); });
        var episodes = new ArrayList<Episode>();
        var episodeNode = body.path("episodes");
        if (episodeNode.isArray()) {
            if (episodeNode.size() > MAX_EPISODES) throw invalid();
            episodeNode.forEach(e -> episodes.add(episode(e)));
        }
        Episode next = body.path("nextEpisode").isObject() ? episode(body.path("nextEpisode")) : null;
        save(user, new Metadata(tmdbId, mediaType, imdbId, integer(body, "tvdbId"), title, text(body, "posterPath"),
                integer(body, "runtimeMins"), releaseDate, genres, episodes, next, OffsetDateTime.now()));
    }

    /** TMDB id of a title by IMDb/TVDB id, if this user's clients have already synced its metadata. */
    public Optional<Integer> findTitle(UUID user, String externalId, String source, String mediaType) {
        if ("imdb_id".equals(source)) {
            return db.sql("SELECT tmdb_id FROM media_metadata_cache WHERE user_id = :user AND imdb_id = :id AND media_type = :type AND refreshed_at > now() - CAST(:maxAge AS interval) LIMIT 1")
                    .param("user", user).param("id", externalId).param("type", mediaType).param("maxAge", CACHE_MAX_AGE).query(Integer.class).optional();
        }
        if ("tvdb_id".equals(source) && externalId != null && externalId.matches("\\d{1,9}")) {
            return db.sql("SELECT tmdb_id FROM media_metadata_cache WHERE user_id = :user AND tvdb_id = :id AND media_type = :type AND refreshed_at > now() - CAST(:maxAge AS interval) LIMIT 1")
                    .param("user", user).param("id", Integer.parseInt(externalId)).param("type", mediaType).param("maxAge", CACHE_MAX_AGE).query(Integer.class).optional();
        }
        return Optional.empty();
    }

    /** Simple title lookup over client-synced metadata, exact titles first; used as a last resort by player imports. */
    public Optional<JsonNode> search(UUID user, String query, String type, String language, Integer year) {
        if (query == null || query.isBlank()) return Optional.empty();
        var out = json.createObjectNode();
        var results = out.putArray("results");
        String escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
        db.sql("""
                SELECT tmdb_id, media_type, title FROM media_metadata_cache
                WHERE user_id = :user AND title ILIKE :q AND (:type = 'multi' OR media_type = :type)
                  AND refreshed_at > now() - CAST(:maxAge AS interval)
                ORDER BY title ILIKE :exact DESC, refreshed_at DESC LIMIT 5
                """).param("user", user).param("q", "%" + escaped + "%").param("exact", escaped)
                .param("type", type).param("maxAge", CACHE_MAX_AGE).query(rs -> {
                    int id = rs.getInt("tmdb_id");
                    String mediaType = rs.getString("media_type");
                    var r = results.addObject().put("id", id);
                    r.put("tv".equals(mediaType) ? "name" : "title", rs.getString("title"));
                    if (type.equals("multi")) r.put("media_type", mediaType);
                });
        return Optional.of(out);
    }

    /** Deletes cache rows older than TMDB's 6-month storage limit. */
    public int purgeExpired() {
        return db.sql("DELETE FROM media_metadata_cache WHERE refreshed_at <= now() - CAST(:maxAge AS interval)")
                .param("maxAge", CACHE_MAX_AGE).update();
    }

    @Scheduled(fixedDelayString = "${scrosync.metadata.purge-interval-ms:3600000}",
            initialDelayString = "${scrosync.metadata.purge-initial-delay-ms:300000}")
    void scheduledPurge() {
        purgeExpired();
    }

    private Episode episode(JsonNode e) {
        if (!e.isObject()) throw invalid();
        return new Episode(requiredInt(e, "season"), requiredInt(e, "episode"), text(e, "airDate"), text(e, "name"),
                integer(e, "runtime"), text(e, "stillPath"), text(e, "overview"));
    }

    private static ApiException invalid() {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_METADATA");
    }

    private static int requiredInt(JsonNode node, String field) {
        var value = node.path(field);
        if (!value.isNumber()) throw invalid();
        return value.asInt();
    }

    private static String text(JsonNode node, String field) {
        if (node == null || !node.hasNonNull(field)) return null;
        String s = node.get(field).asString();
        return s.isEmpty() ? null : s;
    }

    private static Integer integer(JsonNode node, String field) {
        return node != null && node.hasNonNull(field) && node.get(field).isNumber() ? node.get(field).asInt() : null;
    }

    private void save(UUID user, Metadata m) {
        // Locking the user row makes this wait for a running privacy switch, which would otherwise miss this row.
        int saved = db.sql("""
                INSERT INTO media_metadata_cache (user_id, tmdb_id, media_type, imdb_id, tvdb_id, title, poster_path, runtime_mins, release_date,
                    genres_json, seasons_json, next_episode_json, refreshed_at)
                SELECT :user, :id, :type, :imdb, :tvdb, :title, :poster, :runtime, CAST(:release AS date),
                    CAST(:genres AS jsonb), CAST(:seasons AS jsonb), CAST(:next AS jsonb), now()
                FROM users WHERE id = :user AND privacy_mode <> 'E2EE' FOR SHARE
                ON CONFLICT (user_id, tmdb_id, media_type) DO UPDATE SET imdb_id = EXCLUDED.imdb_id, tvdb_id = EXCLUDED.tvdb_id,
                    title = EXCLUDED.title, poster_path = EXCLUDED.poster_path, runtime_mins = EXCLUDED.runtime_mins,
                    release_date = EXCLUDED.release_date, genres_json = EXCLUDED.genres_json, seasons_json = EXCLUDED.seasons_json,
                    next_episode_json = EXCLUDED.next_episode_json, refreshed_at = now()
                """)
                .param("user", user).param("id", m.tmdbId()).param("type", m.mediaType()).param("imdb", m.imdbId()).param("tvdb", m.tvdbId())
                .param("title", m.title()).param("poster", m.posterPath()).param("runtime", m.runtimeMins())
                .param("release", m.releaseDate()).param("genres", json.writeValueAsString(m.genres()))
                .param("seasons", json.writeValueAsString(m.episodes()))
                .param("next", m.nextEpisode() == null ? null : json.writeValueAsString(m.nextEpisode()))
                .update();
        if (saved == 0) throw new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED");
    }

    private Metadata toMetadata(Row r) {
        return new Metadata(r.tmdbId(), r.mediaType(), r.imdbId(), r.tvdbId(), r.title(), r.posterPath(), r.runtimeMins(), r.releaseDate(),
                r.genresJson() == null ? List.of() : json.readValue(r.genresJson(), new TypeReference<List<String>>() {}),
                r.seasonsJson() == null ? List.of() : json.readValue(r.seasonsJson(), new TypeReference<List<Episode>>() {}),
                r.nextEpisodeJson() == null ? null : json.readValue(r.nextEpisodeJson(), Episode.class),
                r.refreshedAt());
    }
}
