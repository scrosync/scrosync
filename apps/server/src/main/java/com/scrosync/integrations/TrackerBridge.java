package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.catalog.MetadataService;
import com.scrosync.integrations.ConnectionService.CompletedKey;
import com.scrosync.integrations.ConnectionService.Connection;
import com.scrosync.integrations.ConnectionService.ProgressState;
import com.scrosync.integrations.ConnectionService.SyncReport;
import com.scrosync.sync.CanonicalKeys;
import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Action;
import com.scrosync.sync.ScrobbleService.Scrobble;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import tools.jackson.databind.JsonNode;

/**
 * Trakt, SIMKL and AniList bridges (official OAuth APIs, allowed by invariant 1). Opt-in per account and only
 * when the operator configured a client id. Two-way: pulls watched history and episode playback progress, and pushes
 * new completed plays and episode resume points. Trakt/SIMKL history is deduplicated per item with the latest
 * watched timestamp winning; AniList progress fills gaps only because it has no per-episode timestamps.
 */
@Component
class TrackerBridge {

    /** userCode is null for AniList, where the user pastes the token AniList shows after authorising. */
    record Start(String type, String userCode, String verificationUrl, String deviceCode, int interval, int expiresIn) {}

    private static final Pattern EPISODE_MARKER = Pattern.compile("^S(\\d+)E(\\d+)$", Pattern.CASE_INSENSITIVE);
    private static final String TRAKT_PAGE_LIMIT = "100";

    private final ConnectionService connections;
    private final MetadataService metadata;
    private final ScrobbleService scrobbles;
    private final String traktUrl, traktId, traktSecret, simklUrl, simklId, anilistUrl, anilistId;

    TrackerBridge(ConnectionService connections, MetadataService metadata, ScrobbleService scrobbles,
                  @Value("${scrosync.trakt.url:https://api.trakt.tv}") String traktUrl,
                  @Value("${scrosync.trakt.client-id:}") String traktId,
                  @Value("${scrosync.trakt.client-secret:}") String traktSecret,
                  @Value("${scrosync.simkl.url:https://api.simkl.com}") String simklUrl,
                  @Value("${scrosync.simkl.client-id:}") String simklId,
                  @Value("${scrosync.anilist.url:https://graphql.anilist.co}") String anilistUrl,
                  @Value("${scrosync.anilist.client-id:}") String anilistId) {
        this.connections = connections;
        this.metadata = metadata;
        this.scrobbles = scrobbles;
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
            if (e.getStatusCode().value() == 400 || e.getStatusCode().value() == 429 || e.getStatusCode().value() == 404) return Optional.empty();
            throw e;
        }
    }

    SyncReport sync(UUID user, Connection c, JsonNode creds) {
        String token = creds.path("token").asString();
        List<CompletedKey> fresh = connections.completedKeys(user).stream()
                .filter(k -> k.lastWatchedAt() != null && (c.lastSyncedAt() == null || k.lastWatchedAt().isAfter(c.lastSyncedAt()))).toList();
        Map<String, OffsetDateTime> importedLatest = new HashMap<>();
        Map<String, Double> pulledProgress = new HashMap<>();
        List<Scrobble> imports = new ArrayList<>();
        int[] skipped = {0};
        return switch (c.type()) {
            case "TRAKT" -> {
                RestClient http = Http.client(traktUrl, Map.of("Authorization", "Bearer " + token,
                        "trakt-api-version", "2", "trakt-api-key", traktId));
                if (c.imports()) traktPull(http, user, imports, importedLatest, pulledProgress, skipped);
                int imported = apply(user, c, imports);
                int exported = 0;
                if (c.exports()) {
                    List<CompletedKey> pushKeys = freshWithoutImported(fresh, importedLatest);
                    if (!pushKeys.isEmpty()) {
                        var report = history(http, pushKeys);
                        exported += report.exported();
                        skipped[0] += report.skipped();
                    }
                    for (var p : freshProgress(user, c, pulledProgress)) {
                        if (traktPause(http, p)) exported++;
                    }
                }
                yield new SyncReport(imported, exported, skipped[0], "OK");
            }
            case "SIMKL" -> {
                RestClient http = Http.client(simklUrl, Map.of("Authorization", "Bearer " + token,
                        "simkl-api-key", simklId, "User-Agent", "scrosync/1.0"));
                if (c.imports()) simklPull(http, c, user, imports, importedLatest, pulledProgress, skipped);
                int imported = apply(user, c, imports);
                int exported = 0;
                if (c.exports()) {
                    List<CompletedKey> pushKeys = freshWithoutImported(fresh, importedLatest);
                    if (!pushKeys.isEmpty()) {
                        var report = simklHistory(http, pushKeys);
                        exported += report.exported();
                        skipped[0] += report.skipped();
                    }
                    for (var p : freshProgress(user, c, pulledProgress)) {
                        if (simklPause(http, p)) exported++;
                    }
                }
                yield new SyncReport(imported, exported, skipped[0], "OK");
            }
            default -> {
                RestClient http = Http.client(anilistUrl, Map.of("Authorization", "Bearer " + token));
                if (c.imports()) anilistPull(http, user, imports, importedLatest, skipped);
                int imported = apply(user, c, imports);
                int exported = 0;
                List<CompletedKey> pushKeys = freshWithoutImported(fresh, importedLatest);
                if (c.exports() && !pushKeys.isEmpty()) {
                    var report = anilist(http, pushKeys, user);
                    exported = report.exported();
                    skipped[0] += report.skipped();
                }
                yield new SyncReport(imported, exported, skipped[0], "OK");
            }
        };
    }

    private int apply(UUID user, Connection c, List<Scrobble> imports) {
        if (!c.imports() || imports.isEmpty()) return 0;
        return (int) scrobbles.apply(user, imports).stream().filter(r -> r.status().equals("RECORDED")).count();
    }

    private List<CompletedKey> freshWithoutImported(List<CompletedKey> fresh, Map<String, OffsetDateTime> importedLatest) {
        return fresh.stream().filter(k -> {
            OffsetDateTime pulled = importedLatest.get(k.canonicalKey());
            return pulled == null || (k.lastWatchedAt() != null && k.lastWatchedAt().isAfter(pulled));
        }).toList();
    }

    private List<ProgressState> freshProgress(UUID user, Connection c, Map<String, Double> pulledProgress) {
        return connections.inProgressEpisodes(user).stream().filter(p ->
                c.lastSyncedAt() == null || (p.lastWatchedAt() != null && p.lastWatchedAt().isAfter(c.lastSyncedAt())))
                .filter(p -> {
                    Double pulled = pulledProgress.get(p.canonicalKey());
                    return pulled == null || Math.abs(pulled - p.progressPct()) >= 2.0;
                }).toList();
    }

    // ------------------------------------------------------------------ Trakt

    private void traktPull(RestClient http, UUID user, List<Scrobble> imports, Map<String, OffsetDateTime> importedLatest,
                           Map<String, Double> pulledProgress, int[] skipped) {
        Map<String, Scrobble> latest = new LinkedHashMap<>();
        int pageCount = 1;
        for (int page = 1; page <= Math.min(pageCount, 50); page++) {
            int wanted = page;
            ResponseEntity<JsonNode> response;
            try {
                response = http.get().uri(b -> b.path("/sync/history").queryParam("page", wanted).queryParam("limit", TRAKT_PAGE_LIMIT).build())
                        .retrieve().toEntity(JsonNode.class);
            } catch (RestClientResponseException e) {
                skipped[0]++;
                break;
            }
            String pages = response.getHeaders().getFirst("X-Pagination-Page-Count");
            if (pages != null) {
                try {
                    pageCount = Math.max(pageCount, Integer.parseInt(pages.trim()));
                } catch (NumberFormatException ignored) {
                    // keep current bound
                }
            }
            JsonNode items = response.getBody();
            if (items == null || !items.isArray() || items.isEmpty()) break;
            for (var item : items) {
                String type = text(item, "type");
                OffsetDateTime at = parseTime(text(item, "watched_at"));
                if (type == null) {
                    skipped[0]++;
                    continue;
                }
                if (type.equals("movie")) {
                    JsonNode movie = object(item, "movie");
                    String key = canonical("movie", ids(movie), null, null);
                    if (key == null) {
                        skipped[0]++;
                        continue;
                    }
                    addLatest(latest, new Scrobble("trakt", key, Action.WATCHED, 100.0,
                            at != null ? at : OffsetDateTime.now(), text(movie, "title"), at != null ? "exact" : "unknown"));
                } else if (type.equals("episode")) {
                    JsonNode show = object(item, "show");
                    JsonNode episode = object(item, "episode");
                    String key = canonical("episode", ids(show), intValue(episode, "season"), intValue(episode, "number"));
                    if (key == null) {
                        skipped[0]++;
                        continue;
                    }
                    addLatest(latest, new Scrobble("trakt", key, Action.WATCHED, 100.0,
                            at != null ? at : OffsetDateTime.now(), text(show, "title"), at != null ? "exact" : "unknown"));
                }
            }
        }
        for (var e : latest.entrySet()) {
            imports.add(e.getValue());
            if (e.getValue().at() != null) importedLatest.put(e.getKey(), e.getValue().at());
        }
        try {
            JsonNode playback = http.get().uri(b -> b.path("/sync/playback").queryParam("limit", TRAKT_PAGE_LIMIT).build())
                    .retrieve().body(JsonNode.class);
            if (playback != null && playback.isArray()) {
                for (var item : playback) {
                    if (!"episode".equals(text(item, "type"))) continue;
                    JsonNode show = object(item, "show"), episode = object(item, "episode");
                    Double progress = Webhooks.num(item.get("progress"));
                    String key = canonical("episode", ids(show), intValue(episode, "season"), intValue(episode, "number"));
                    if (key == null || progress == null || scrobbles.completed(user, key)) continue;
                    OffsetDateTime at = parseTime(text(item, "paused_at"));
                    pulledProgress.put(key, progress);
                    imports.add(new Scrobble("trakt", key, Action.PAUSE, progress, at != null ? at : OffsetDateTime.now(),
                            text(show, "title"), at != null ? "exact" : "unknown"));
                }
            }
        } catch (RestClientResponseException e) {
            skipped[0]++;
        }
    }

    /** Trakt and SIMKL share the /sync/history shape: movies by TMDB id, episodes nested under show -> season. */
    private SyncReport history(RestClient http, List<CompletedKey> keys) {
        Map<String, Object> body = historyBody(keys);
        http.post().uri("/sync/history").body(body).retrieve().toBodilessEntity();
        int skipped = skippedInHistory(keys);
        return new SyncReport(0, keys.size() - skipped, skipped, "OK");
    }

    private Map<String, Object> historyBody(List<CompletedKey> keys) {
        List<Map<String, Object>> movies = new ArrayList<>();
        Map<Integer, Map<Integer, List<Map<String, Object>>>> shows = new TreeMap<>();
        for (var k : keys) {
            var p = CanonicalKeys.parse(k.canonicalKey());
            if (p == null || !p.scheme().equals("tmdb")) continue;
            String at = k.lastWatchedAt().toInstant().toString();
            if (p.kind().equals("movie")) movies.add(Map.of("watched_at", at, "ids", Map.of("tmdb", Integer.parseInt(p.id()))));
            else if (p.season() != null) shows.computeIfAbsent(Integer.parseInt(p.id()), x -> new TreeMap<>())
                    .computeIfAbsent(p.season(), x -> new ArrayList<>()).add(Map.of("number", p.episode(), "watched_at", at));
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
        return body;
    }

    private static int skippedInHistory(List<CompletedKey> keys) {
        return (int) keys.stream().filter(k -> {
            var p = CanonicalKeys.parse(k.canonicalKey());
            return p == null || !p.scheme().equals("tmdb") || (p.kind().equals("show") && p.season() == null);
        }).count();
    }

    private boolean traktPause(RestClient http, ProgressState p) {
        var parsed = CanonicalKeys.parse(p.canonicalKey());
        if (parsed == null || parsed.season() == null) return false;
        Map<String, Object> ids = schemeIds(parsed.scheme(), parsed.id());
        if (ids.isEmpty()) return false;
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("progress", p.progressPct());
        body.put("app_version", "1.0.0");
        body.put("app_date", LocalDate.now().toString());
        body.put("show", Map.of("ids", ids));
        body.put("episode", Map.of("season", parsed.season(), "number", parsed.episode()));
        http.post().uri("/scrobble/pause").body(body).retrieve().toBodilessEntity();
        return true;
    }

    // ------------------------------------------------------------------ SIMKL

    private void simklPull(RestClient http, Connection c, UUID user, List<Scrobble> imports,
                           Map<String, OffsetDateTime> importedLatest, Map<String, Double> pulledProgress, int[] skipped) {
        String client = simklId == null ? "" : simklId;
        String all;
        try {
            JsonNode activities = http.get().uri(b -> b.path("/sync/activities")
                    .queryParam("client_id", client).queryParam("app-name", "scrosync").queryParam("app-version", "1.0").build())
                    .retrieve().body(JsonNode.class);
            all = text(activities, "all");
        } catch (RestClientResponseException e) {
            skipped[0]++;
            return;
        }
        if (all == null || all.isBlank() || all.equals(c.syncCursor())) return;
        Map<String, Scrobble> latest = new LinkedHashMap<>();
        try {
            JsonNode root = http.get().uri(b -> {
                var spec = b.path("/sync/all-items").queryParam("client_id", client)
                        .queryParam("app-name", "scrosync").queryParam("app-version", "1.0")
                        .queryParam("extended", "full").queryParam("episode_watched_at", "yes")
                        .queryParam("include_all_episodes", "original");
                if (c.syncCursor() != null && !c.syncCursor().isBlank()) spec.queryParam("date_from", c.syncCursor());
                return spec.build();
            }).retrieve().body(JsonNode.class);
            if (root != null) {
                for (String bucket : List.of("movies", "shows", "anime")) {
                    for (var item : flattenBucket(root.get(bucket))) {
                        JsonNode movie = object(item, "movie");
                        JsonNode show = object(item, "show");
                        OffsetDateTime last = parseTime(firstNonBlank(text(item, "last_watched_at"), text(show, "last_watched_at")));
                        if (movie != null || root.has(bucket) && bucket.equals("movies")) {
                            JsonNode media = movie != null ? movie : item;
                            String key = canonical("movie", ids(media), null, null);
                            if (key != null && last != null) {
                                addLatest(latest, new Scrobble("simkl", key, Action.WATCHED, 100.0, last,
                                        text(media, "title"), "exact"));
                            }
                            continue;
                        }
                        if (show == null) continue;
                        boolean anyEpisode = false;
                        JsonNode seasons = item.get("seasons");
                        if (seasons != null && seasons.isArray()) {
                            for (var season : seasons) {
                                Integer seasonNo = intValue(season, "number");
                                JsonNode episodes = season.get("episodes");
                                if (seasonNo == null || episodes == null || !episodes.isArray()) continue;
                                for (var ep : episodes) {
                                    Integer epNo = intValue(ep, "number");
                                    String key = canonical("episode", ids(show), seasonNo, epNo);
                                    if (key == null) continue;
                                    OffsetDateTime at = parseTime(text(ep, "watched_at"));
                                    if (at == null) at = last;
                                    if (at == null) at = OffsetDateTime.now();
                                    addLatest(latest, new Scrobble("simkl", key, Action.WATCHED, 100.0, at,
                                            text(show, "title"), text(ep, "watched_at") != null ? "exact" : "unknown"));
                                    anyEpisode = true;
                                }
                            }
                        }
                        if (!anyEpisode) {
                            Matcher m = EPISODE_MARKER.matcher(text(item, "last_watched") == null ? "" : text(item, "last_watched").trim());
                            if (m.matches()) {
                                String key = canonical("episode", ids(show), Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)));
                                if (key != null) {
                                    addLatest(latest, new Scrobble("simkl", key, Action.WATCHED, 100.0,
                                            last != null ? last : OffsetDateTime.now(), text(show, "title"),
                                            last != null ? "exact" : "unknown"));
                                }
                            }
                        }
                    }
                }
            }
        } catch (RestClientResponseException e) {
            skipped[0]++;
            return;
        }
        for (var e : latest.entrySet()) {
            imports.add(e.getValue());
            if (e.getValue().at() != null) importedLatest.put(e.getKey(), e.getValue().at());
        }
        try {
            JsonNode playback = http.get().uri(b -> b.path("/sync/playback/episodes")
                    .queryParam("client_id", client).queryParam("app-name", "scrosync").queryParam("app-version", "1.0").build())
                    .retrieve().body(JsonNode.class);
            if (playback != null && playback.isArray()) {
                for (var item : playback) {
                    JsonNode show = object(item, "show"), episode = object(item, "episode"), anime = object(item, "anime");
                    JsonNode media = show != null ? show : anime;
                    Double progress = Webhooks.num(item.get("progress"));
                    String key = canonical("episode", ids(media), intValue(episode, "season"), intValue(episode, "number"));
                    if (key == null || progress == null || scrobbles.completed(user, key)) continue;
                    OffsetDateTime at = parseTime(text(item, "paused_at"));
                    pulledProgress.put(key, progress);
                    imports.add(new Scrobble("simkl", key, Action.PAUSE, progress, at != null ? at : OffsetDateTime.now(),
                            text(media, "title"), at != null ? "exact" : "unknown"));
                }
            }
        } catch (RestClientResponseException e) {
            skipped[0]++;
        }
        connections.updateCursor(c.id(), all);
    }

    private SyncReport simklHistory(RestClient http, List<CompletedKey> keys) {
        Map<String, Object> body = historyBody(keys);
        http.post().uri(b -> b.path("/sync/history").queryParam("client_id", simklId == null ? "" : simklId)
                .queryParam("app-name", "scrosync").queryParam("app-version", "1.0").build())
                .body(body).retrieve().toBodilessEntity();
        int skipped = skippedInHistory(keys);
        return new SyncReport(0, keys.size() - skipped, skipped, "OK");
    }

    private boolean simklPause(RestClient http, ProgressState p) {
        var parsed = CanonicalKeys.parse(p.canonicalKey());
        if (parsed == null || parsed.season() == null) return false;
        Map<String, Object> ids = schemeIds(parsed.scheme(), parsed.id());
        if (ids.isEmpty()) return false;
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("progress", p.progressPct());
        body.put("app_version", "1.0");
        body.put("app_date", LocalDate.now().toString());
        body.put("show", Map.of("ids", ids));
        body.put("episode", Map.of("season", parsed.season(), "number", parsed.episode()));
        http.post().uri(b -> b.path("/scrobble/pause").queryParam("client_id", simklId == null ? "" : simklId)
                .queryParam("app-name", "scrosync").queryParam("app-version", "1.0").build())
                .body(body).retrieve().toBodilessEntity();
        return true;
    }

    /** Response buckets may be arrays or status-keyed objects of arrays. */
    private static List<JsonNode> flattenBucket(JsonNode bucket) {
        List<JsonNode> out = new ArrayList<>();
        if (bucket == null || bucket.isNull()) return out;
        if (bucket.isArray()) {
            bucket.forEach(out::add);
        } else if (bucket.isObject()) {
            for (var e : bucket.properties()) {
                if (e.getValue().isArray()) e.getValue().forEach(out::add);
                else if (e.getValue().isObject()) flattenBucket(e.getValue()).forEach(out::add);
            }
        }
        return out;
    }

    // ------------------------------------------------------------------ AniList

    private void anilistPull(RestClient http, UUID user, List<Scrobble> imports, Map<String, OffsetDateTime> importedLatest, int[] skipped) {
        Integer viewer;
        try {
            JsonNode me = http.post().body(Map.of("query", "{ Viewer { id } }")).retrieve().body(JsonNode.class);
            viewer = intValue(object(object(me, "data"), "Viewer"), "id");
        } catch (RestClientResponseException e) {
            skipped[0]++;
            return;
        }
        if (viewer == null) return;
        String query = """
                query ($userId: Int) {
                  MediaListCollection(userId: $userId, type: ANIME) {
                    lists {
                      entries {
                        id status progress updatedAt completedAt
                        media { id title { english romaji } episodes }
                      }
                    }
                  }
                }
                """;
        JsonNode data;
        try {
            data = http.post().body(Map.of("query", query, "variables", Map.of("userId", viewer))).retrieve().body(JsonNode.class);
        } catch (RestClientResponseException e) {
            skipped[0]++;
            return;
        }
        JsonNode collection = object(object(data, "data"), "MediaListCollection");
        if (collection == null) return;
        JsonNode lists = collection.get("lists");
        if (lists == null || !lists.isArray()) return;
        Map<String, Scrobble> latest = new LinkedHashMap<>();
        for (var list : lists) {
            JsonNode entries = list.get("entries");
            if (entries == null || !entries.isArray()) continue;
            for (var entry : entries) {
                int progress = entry.path("progress").asInt(0);
                if (progress <= 0) continue;
                JsonNode media = object(entry, "media");
                JsonNode title = object(media, "title");
                String english = text(title, "english");
                String romaji = text(title, "romaji");
                Integer tmdb = findExactAnimeTmdb(user, english, romaji);
                if (tmdb == null) {
                    skipped[0]++;
                    continue;
                }
                var epMeta = metadata.get(user, tmdb, "tv").orElse(null);
                if (epMeta == null || epMeta.episodes().isEmpty()) {
                    skipped[0]++;
                    continue;
                }
                List<MetadataService.Episode> regular = epMeta.episodes().stream()
                        .filter(e -> e.season() > 0).sorted(Comparator.comparingInt(MetadataService.Episode::season)
                                .thenComparingInt(MetadataService.Episode::episode)).limit(progress).toList();
                OffsetDateTime at = parseTime(firstNonBlank(text(entry, "completedAt"), text(entry, "updatedAt")));
                for (var ep : regular) {
                    String key = CanonicalKeys.of("episode", tmdb, null, null, ep.season(), ep.episode());
                    if (key == null) continue;
                    addLatest(latest, new Scrobble("anilist", key, Action.WATCHED, 100.0,
                            at != null ? at : OffsetDateTime.now(), epMeta.title(), "unknown"));
                }
            }
        }
        for (var e : latest.entrySet()) {
            imports.add(e.getValue());
            if (e.getValue().at() != null) importedLatest.put(e.getKey(), e.getValue().at());
        }
    }

    private Integer findExactAnimeTmdb(UUID user, String english, String romaji) {
        for (String title : new String[] {english, romaji}) {
            if (title == null || title.isBlank()) continue;
            JsonNode results = metadata.search(user, title, "tv", null, null).map(r -> r.path("results")).orElse(null);
            if (results == null || !results.isArray()) continue;
            for (var result : results) {
                String name = text(result, "name");
                if (name != null && (name.equalsIgnoreCase(english) || name.equalsIgnoreCase(romaji))) {
                    Integer id = intValue(result, "id");
                    if (id != null) return id;
                }
            }
        }
        return null;
    }

    private static final String SEARCH = "query ($q: String) { Media(search: $q, type: ANIME) { id title { english romaji } } }";
    private static final String SAVE = "mutation ($id: Int, $p: Int) { SaveMediaListEntry(mediaId: $id, progress: $p) { id } }";

    /**
     * AniList is anime-only and has no TMDB ids: a show is pushed only when AniList's top search hit has exactly the
     * same English or romaji title as TMDB. Progress is the number of episodes completed in ScroSync.
     */
    private SyncReport anilist(RestClient http, List<CompletedKey> fresh, UUID user) {
        Map<Integer, Integer> progress = new TreeMap<>();
        for (var k : connections.completedKeys(user)) {
            var p = CanonicalKeys.parse(k.canonicalKey());
            if (p != null && p.kind().equals("show") && p.season() != null && p.season() > 0) progress.merge(Integer.parseInt(p.id()), 1, Integer::sum);
        }
        var touched = fresh.stream().map(k -> CanonicalKeys.parse(k.canonicalKey())).filter(p -> p != null && p.kind().equals("show") && p.season() != null && p.scheme().equals("tmdb"))
                .map(p -> Integer.parseInt(p.id())).distinct().toList();
        int exported = 0, skipped = 0;
        for (int show : touched) {
            String title = metadata.get(user, show, "tv").map(MetadataService.Metadata::title).orElse(null);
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

    // ------------------------------------------------------------------ helpers

    private static void addLatest(Map<String, Scrobble> latest, Scrobble candidate) {
        Scrobble current = latest.get(candidate.key());
        if (current == null || (candidate.at() != null && (current.at() == null || candidate.at().isAfter(current.at())))) {
            latest.put(candidate.key(), candidate);
        }
    }

    private static JsonNode object(JsonNode node, String field) {
        if (node == null || !node.isObject()) return null;
        JsonNode value = node.get(field);
        return value != null && value.isObject() ? value : null;
    }

    private static JsonNode ids(JsonNode media) {
        if (media == null) return null;
        JsonNode ids = media.get("ids");
        return ids != null && ids.isObject() ? ids : media;
    }

    private static String text(JsonNode node, String field) {
        if (node == null || !node.isObject()) return null;
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asString();
    }

    private static Integer intValue(JsonNode node, String field) {
        if (node == null || !node.isObject()) return null;
        JsonNode value = node.get(field);
        if (value == null || value.isNull()) return null;
        if (value.isNumber()) return value.asInt();
        try {
            return Integer.valueOf(value.asString().trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static String canonical(String type, JsonNode ids, Integer season, Integer episode) {
        if (ids == null) return null;
        Integer tmdb = intValue(ids, "tmdb");
        String imdb = text(ids, "imdb");
        Integer tvdb = intValue(ids, "tvdb");
        return CanonicalKeys.of(type, tmdb, imdb, tvdb, season, episode);
    }

    private static Map<String, Object> schemeIds(String scheme, String id) {
        return switch (scheme) {
            case "tmdb" -> Map.of("tmdb", Integer.parseInt(id));
            case "imdb" -> Map.of("imdb", id);
            case "tvdb" -> Map.of("tvdb", Integer.parseInt(id));
            default -> Map.of();
        };
    }

    private static OffsetDateTime parseTime(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            return OffsetDateTime.parse(value);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static String firstNonBlank(String a, String b) {
        return a != null && !a.isBlank() ? a : b;
    }

    private static void require(String clientId) {
        if (clientId == null || clientId.isBlank()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "TRACKER_NOT_CONFIGURED");
    }
}
