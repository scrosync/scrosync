package com.streamsync.integrations;

import com.streamsync.ApiException;
import com.streamsync.catalog.MetadataService;
import com.streamsync.integrations.ConnectionService.CompletedKey;
import com.streamsync.integrations.ConnectionService.Connection;
import com.streamsync.integrations.ConnectionService.SyncReport;
import com.streamsync.sync.CanonicalKeys;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import tools.jackson.databind.JsonNode;

/**
 * Optional Trakt, SIMKL and AniList bridges (official OAuth APIs, allowed by invariant 1). Opt-in per account and only
 * when the operator configured a client id. One-way: completed plays since the last push go out; nothing comes back,
 * so these never fight the local merge rules.
 */
@Component
class TrackerBridge {

    /** userCode is null for AniList, where the user pastes the token AniList shows after authorising. */
    record Start(String type, String userCode, String verificationUrl, String deviceCode, int interval, int expiresIn) {}

    private final ConnectionService connections;
    private final MetadataService metadata;
    private final String traktUrl, traktId, traktSecret, simklUrl, simklId, anilistUrl, anilistId;

    TrackerBridge(ConnectionService connections, MetadataService metadata,
                  @Value("${streamsync.trakt.url:https://api.trakt.tv}") String traktUrl,
                  @Value("${streamsync.trakt.client-id:}") String traktId,
                  @Value("${streamsync.trakt.client-secret:}") String traktSecret,
                  @Value("${streamsync.simkl.url:https://api.simkl.com}") String simklUrl,
                  @Value("${streamsync.simkl.client-id:}") String simklId,
                  @Value("${streamsync.anilist.url:https://graphql.anilist.co}") String anilistUrl,
                  @Value("${streamsync.anilist.client-id:}") String anilistId) {
        this.connections = connections;
        this.metadata = metadata;
        this.traktUrl = traktUrl;
        this.traktId = traktId;
        this.traktSecret = traktSecret;
        this.simklUrl = simklUrl;
        this.simklId = simklId;
        this.anilistUrl = anilistUrl;
        this.anilistId = anilistId;
    }

    Start start(String type) {
        return switch (type) {
            case "TRAKT" -> {
                require(traktId);
                var r = Http.client(traktUrl, Map.of()).post().uri("/oauth/device/code").body(Map.of("client_id", traktId)).retrieve().body(JsonNode.class);
                yield new Start(type, r.path("user_code").asString(), r.path("verification_url").asString(), r.path("device_code").asString(),
                        r.path("interval").asInt(5), r.path("expires_in").asInt(600));
            }
            case "SIMKL" -> {
                require(simklId);
                var r = Http.client(simklUrl, Map.of()).get().uri(u -> u.path("/oauth/pin").queryParam("client_id", simklId).build()).retrieve().body(JsonNode.class);
                String code = r.path("user_code").asString();
                yield new Start(type, code, r.path("verification_url").asString("https://simkl.com/pin"), code, r.path("interval").asInt(5), r.path("expires_in").asInt(900));
            }
            default -> {
                require(anilistId);
                yield new Start(type, null, "https://anilist.co/api/v2/oauth/authorize?client_id=" + anilistId + "&response_type=token", null, 0, 0);
            }
        };
    }

    /** The access token once the user approved the code; empty while pending. */
    Optional<String> poll(String type, String deviceCode) {
        try {
            JsonNode r = switch (type) {
                case "TRAKT" -> Http.client(traktUrl, Map.of()).post().uri("/oauth/device/token")
                        .body(Map.of("code", deviceCode, "client_id", traktId, "client_secret", traktSecret)).retrieve().body(JsonNode.class);
                case "SIMKL" -> Http.client(simklUrl, Map.of()).get()
                        .uri(u -> u.path("/oauth/pin/{code}").queryParam("client_id", simklId).build(deviceCode)).retrieve().body(JsonNode.class);
                default -> throw new ApiException(HttpStatus.BAD_REQUEST, "NO_DEVICE_FLOW");
            };
            return Optional.ofNullable(Webhooks.str(r == null ? null : r.path("access_token")));
        } catch (RestClientResponseException e) {
            // Trakt answers 400 while the user has not approved yet, 429 if polled too fast.
            if (e.getStatusCode().value() == 400 || e.getStatusCode().value() == 429) return Optional.empty();
            throw e;
        }
    }

    SyncReport push(UUID user, Connection c, JsonNode creds) {
        String token = creds.path("token").asString();
        OffsetDateTime since = c.lastSyncedAt();
        List<CompletedKey> fresh = connections.completedKeys(user).stream()
                .filter(k -> k.lastWatchedAt() != null && (since == null || k.lastWatchedAt().isAfter(since))).toList();
        if (fresh.isEmpty()) return new SyncReport(0, 0, 0, "OK");
        return switch (c.type()) {
            case "TRAKT" -> history(Http.client(traktUrl, Map.of("Authorization", "Bearer " + token, "trakt-api-version", "2", "trakt-api-key", traktId)), fresh);
            case "SIMKL" -> history(Http.client(simklUrl, Map.of("Authorization", "Bearer " + token, "simkl-api-key", simklId)), fresh);
            default -> anilist(Http.client(anilistUrl, Map.of("Authorization", "Bearer " + token)), fresh, user);
        };
    }

    /** Trakt and SIMKL share the /sync/history shape: movies by TMDB id, episodes nested under show -> season. */
    private SyncReport history(RestClient http, List<CompletedKey> keys) {
        List<Map<String, Object>> movies = new ArrayList<>();
        Map<Integer, Map<Integer, List<Map<String, Object>>>> shows = new TreeMap<>();
        int skipped = 0;
        for (var k : keys) {
            var p = CanonicalKeys.parse(k.canonicalKey());
            if (p == null || !p.scheme().equals("tmdb")) {
                skipped++;
                continue;
            }
            String at = k.lastWatchedAt().toInstant().toString();
            if (p.kind().equals("movie")) movies.add(Map.of("watched_at", at, "ids", Map.of("tmdb", Integer.parseInt(p.id()))));
            else if (p.season() != null) shows.computeIfAbsent(Integer.parseInt(p.id()), x -> new TreeMap<>())
                    .computeIfAbsent(p.season(), x -> new ArrayList<>()).add(Map.of("number", p.episode(), "watched_at", at));
            else skipped++;
        }
        List<Map<String, Object>> showBody = new ArrayList<>();
        shows.forEach((id, seasons) -> {
            List<Map<String, Object>> s = new ArrayList<>();
            seasons.forEach((n, eps) -> s.add(Map.of("number", n, "episodes", eps)));
            showBody.add(Map.of("ids", Map.of("tmdb", id), "seasons", s));
        });
        var body = new LinkedHashMap<String, Object>();
        body.put("movies", movies);
        body.put("shows", showBody);
        http.post().uri("/sync/history").body(body).retrieve().toBodilessEntity();
        return new SyncReport(0, keys.size() - skipped, skipped, "OK");
    }

    private static final String SEARCH = "query ($q: String) { Media(search: $q, type: ANIME) { id title { english romaji } } }";
    private static final String SAVE = "mutation ($id: Int, $p: Int) { SaveMediaListEntry(mediaId: $id, progress: $p) { id } }";

    /**
     * AniList is anime-only and has no TMDB ids: a show is pushed only when AniList's top search hit has exactly the
     * same English or romaji title as TMDB. Progress is the number of episodes completed in StreamSync.
     */
    private SyncReport anilist(RestClient http, List<CompletedKey> fresh, UUID user) {
        Map<Integer, Integer> progress = new TreeMap<>();
        for (var k : connections.completedKeys(user)) {
            var p = CanonicalKeys.parse(k.canonicalKey());
            if (p != null && p.kind().equals("show") && p.season() != null && p.season() > 0) progress.merge(Integer.parseInt(p.id()), 1, Integer::sum);
        }
        var touched = fresh.stream().map(k -> CanonicalKeys.parse(k.canonicalKey())).filter(p -> p != null && p.kind().equals("show") && p.season() != null)
                .map(p -> Integer.parseInt(p.id())).distinct().toList();
        int exported = 0, skipped = 0;
        for (int show : touched) {
            String title = metadata.get(show, "tv").map(MetadataService.Metadata::title).orElse(null);
            var hit = title == null ? null : http.post().body(Map.of("query", SEARCH, "variables", Map.of("q", title))).retrieve().body(JsonNode.class).path("data").path("Media");
            boolean same = hit != null && (title.equalsIgnoreCase(hit.path("title").path("english").asString("")) || title.equalsIgnoreCase(hit.path("title").path("romaji").asString("")));
            if (!same) {
                skipped++;
                continue;
            }
            http.post().body(Map.of("query", SAVE, "variables", Map.of("id", hit.path("id").asInt(), "p", progress.getOrDefault(show, 0)))).retrieve().toBodilessEntity();
            exported++;
        }
        return new SyncReport(0, exported, skipped, "OK");
    }

    private static void require(String clientId) {
        if (clientId == null || clientId.isBlank()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "TRACKER_NOT_CONFIGURED");
    }
}
