package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.catalog.MetadataService;
import com.scrosync.integrations.ConnectionService.CompletedKey;
import com.scrosync.integrations.ConnectionService.Connection;
import com.scrosync.integrations.ConnectionService.ProgressState;
import com.scrosync.integrations.ConnectionService.Push;
import com.scrosync.integrations.ConnectionService.SyncReport;
import com.scrosync.sync.CanonicalKeys;
import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Action;
import com.scrosync.sync.ScrobbleService.Scrobble;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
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
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.util.UriBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.MissingNode;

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

    private static final Pattern EPISODE_MARKER = Pattern.compile("^S(\\d{1,9})E(\\d{1,9})$", Pattern.CASE_INSENSITIVE);
    private static final String TRAKT_PAGE_LIMIT = "100";
    /** Trakt tokens live about a day; a sync takes minutes, so an hour left is always enough for one. */
    private static final long REFRESH_BEFORE_SECONDS = 3600;
    /** Plays per request. Each batch is recorded once sent, so a failure repeats one batch at most. */
    private static final int HISTORY_BATCH = 500;
    /** Same rule as ScrobbleService: reports of one title within 5 minutes are one play. */
    private static final Duration SAME_PLAY = Duration.ofMinutes(5);

    private final ConnectionService connections;
    private final MetadataService metadata;
    private final ScrobbleService scrobbles;
    private final JsonMapper json;
    private final String traktUrl, traktId, traktSecret, simklUrl, simklId, anilistUrl, anilistId;

    TrackerBridge(ConnectionService connections, MetadataService metadata, ScrobbleService scrobbles, JsonMapper json,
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
        this.json = json;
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

    /** The credentials to store once the user approved the code; empty while pending. */
    Optional<Map<String, Object>> poll(String type, String deviceCode) {
        try {
            JsonNode r = switch (type) {
                case "TRAKT" -> Http.client(traktUrl, Map.of()).post().uri("/oauth/device/token")
                        .body(Map.of("code", deviceCode, "client_id", traktId, "client_secret", traktSecret)).retrieve().body(JsonNode.class);
                case "SIMKL" -> Http.client(simklUrl, Map.of()).get()
                        .uri(u -> u.path("/oauth/pin/{code}").queryParam("client_id", simklId).build(deviceCode)).retrieve().body(JsonNode.class);
                default -> throw new ApiException(HttpStatus.BAD_REQUEST, "NO_DEVICE_FLOW");
            };
            return credentials(r);
        } catch (RestClientResponseException e) {
            // Trakt answers 400 while the user has not approved yet, 429 if polled too fast.
            if (e.getStatusCode().value() == 400 || e.getStatusCode().value() == 429 || e.getStatusCode().value() == 404) return Optional.empty();
            throw e;
        }
    }

    /** Only Trakt sends a refresh token. SIMKL tokens last until the user revokes them, AniList tokens a year. */
    private static Optional<Map<String, Object>> credentials(JsonNode r) {
        String token = text(r, "access_token");
        if (token == null || token.isBlank()) return Optional.empty();
        String refresh = text(r, "refresh_token");
        if (refresh == null || refresh.isBlank()) return Optional.of(Map.of("token", token));
        long expiresAt = Instant.now().getEpochSecond() + r.path("expires_in").asLong(86_400);
        return Optional.of(Map.of("token", token, "refreshToken", refresh, "expiresAt", expiresAt));
    }

    /** Runs under the connection's claim, so two runs never use up the same refresh token. */
    private String traktToken(UUID user, Connection c, JsonNode creds) {
        String refresh = text(creds, "refreshToken");
        // Signed in before refresh tokens were stored: works until Trakt refuses it.
        if (refresh == null || creds.path("expiresAt").asLong(0) - Instant.now().getEpochSecond() > REFRESH_BEFORE_SECONDS) {
            return creds.path("token").asString();
        }
        JsonNode r;
        try {
            r = Http.client(traktUrl, Map.of()).post().uri("/oauth/token").body(Map.of("refresh_token", refresh,
                    "client_id", traktId, "client_secret", traktSecret, "redirect_uri", "urn:ietf:wg:oauth:2.0:oob",
                    "grant_type", "refresh_token")).retrieve().body(JsonNode.class);
        } catch (HttpClientErrorException.BadRequest e) {
            throw signInAgain();
        }
        var fresh = credentials(r).orElseThrow(() -> new ApiException(HttpStatus.BAD_GATEWAY, "UPSTREAM_ERROR"));
        // Trakt replaced the refresh token as well: store it before anything else can fail.
        connections.saveCredentials(user, c.id(), json.valueToTree(fresh));
        return (String) fresh.get("token");
    }

    /** What a tracker means when it refuses a sign-in with another status than 401. */
    private static HttpClientErrorException signInAgain() {
        return HttpClientErrorException.create(HttpStatus.UNAUTHORIZED, "sign in again", HttpHeaders.EMPTY, new byte[0], null);
    }

    SyncReport sync(UUID user, Connection c, JsonNode creds) {
        String token = c.type().equals("TRAKT") ? traktToken(user, c, creds) : creds.path("token").asString();
        RestClient http = Http.patient(switch (c.type()) {
            case "TRAKT" -> Http.client(traktUrl, Map.of("Authorization", "Bearer " + token,
                    "trakt-api-version", "2", "trakt-api-key", traktId));
            case "SIMKL" -> Http.client(simklUrl, Map.of("Authorization", "Bearer " + token,
                    "simkl-api-key", simklId, "User-Agent", "scrosync/1.0"));
            default -> Http.client(anilistUrl, Map.of("Authorization", "Bearer " + token));
        });
        Map<String, OffsetDateTime> importedLatest = new HashMap<>();
        Map<String, Double> pulledProgress = new HashMap<>();
        List<Scrobble> imports = new ArrayList<>();
        int[] skipped = {0};
        String cursor = null;
        if (c.imports()) {
            switch (c.type()) {
                case "TRAKT" -> cursor = traktPull(http, c, user, imports, importedLatest, pulledProgress, skipped);
                case "SIMKL" -> cursor = simklPull(http, c, user, imports, importedLatest, pulledProgress, skipped);
                default -> anilistPull(http, user, imports, importedLatest, skipped);
            }
        }
        int imported = apply(user, c, imports);
        connections.recordWatched(c.id(), importedLatest);
        // Last: when the import fails, the next sync has to read the same plays again.
        if (cursor != null) connections.updateCursor(c.id(), cursor);

        int exported = 0;
        if (c.exports()) {
            Map<String, Push> known = connections.pushes(c.id());
            List<CompletedKey> fresh = connections.completedKeys(user).stream()
                    .filter(k -> k.lastWatchedAt() != null && isNewPlay(known.get(k.canonicalKey()), k)).toList();
            if (c.type().equals("ANILIST")) {
                exported = anilist(http, c, fresh, user, skipped);
            } else {
                exported = history(http, c, fresh, skipped);
                for (var p : connections.inProgressEpisodes(user)) {
                    if (!isNewProgress(known.get(p.canonicalKey()), p)) continue;
                    Double pulled = pulledProgress.get(p.canonicalKey());
                    if (pulled == null || Math.abs(pulled - p.progressPct()) >= 2.0) {
                        if (pause(http, c, p)) exported++;
                        else skipped[0]++;
                    }
                    connections.recordPush(c.id(), p.canonicalKey(), "PROGRESS", p.lastWatchedAt());
                }
            }
        }
        return new SyncReport(imported, exported, skipped[0], "OK");
    }

    private int apply(UUID user, Connection c, List<Scrobble> imports) {
        if (!c.imports() || imports.isEmpty()) return 0;
        return (int) scrobbles.apply(user, imports).stream().filter(r -> r.status().equals("RECORDED")).count();
    }

    /**
     * Whether the tracker lacks this play. Compared with what was sent or read before, not with the time of the last
     * sync, because a play can reach ScroSync long after it was watched. A play without an exact time is only new when
     * it cannot be the one the tracker has.
     */
    private static boolean isNewPlay(Push known, CompletedKey play) {
        if (known == null || !known.action().equals("WATCHED") || known.watchedAt() == null) return true;
        return switch (play.precision()) {
            case "exact" -> play.lastWatchedAt().isAfter(known.watchedAt().plus(SAME_PLAY));
            case "day_only" -> !play.lastWatchedAt().isBefore(known.watchedAt().plusDays(1));
            default -> false;
        };
    }

    private static boolean isNewProgress(Push known, ProgressState progress) {
        if (known == null || !known.action().equals("PROGRESS")) return true;
        return progress.lastWatchedAt() != null && (known.watchedAt() == null || progress.lastWatchedAt().isAfter(known.watchedAt()));
    }

    /**
     * Trakt and SIMKL share the /sync/history shape: movies by TMDB id, episodes nested under show -> season. Returns how
     * many plays were sent.
     */
    private int history(RestClient http, Connection c, List<CompletedKey> fresh, int[] skipped) {
        var plays = fresh.stream().filter(k -> {
            var p = CanonicalKeys.parse(k.canonicalKey());
            return p != null && p.scheme().equals("tmdb") && (p.kind().equals("movie") || p.season() != null);
        }).toList();
        skipped[0] += fresh.size() - plays.size();
        for (int i = 0; i < plays.size(); i += HISTORY_BATCH) {
            var batch = plays.subList(i, Math.min(i + HISTORY_BATCH, plays.size()));
            var post = http.post();
            (c.type().equals("TRAKT") ? post.uri("/sync/history") : post.uri(b -> simklUri(b, "/sync/history")))
                    .body(historyBody(batch)).retrieve().toBodilessEntity();
            connections.recordWatched(c.id(), batch.stream().collect(Collectors.toMap(CompletedKey::canonicalKey, CompletedKey::lastWatchedAt)));
        }
        return plays.size();
    }

    // ------------------------------------------------------------------ Trakt

    /** Reads the whole history, but only when it changed. Returns the new cursor. */
    private String traktPull(RestClient http, Connection c, UUID user, List<Scrobble> imports, Map<String, OffsetDateTime> importedLatest,
                             Map<String, Double> pulledProgress, int[] skipped) {
        String cursor = traktCursor(http);
        Map<String, Scrobble> latest = new LinkedHashMap<>();
        int pageCount = cursor != null && cursor.equals(c.syncCursor()) ? 0 : 1;
        for (int page = 1; page <= pageCount; page++) {
            int wanted = page;
            ResponseEntity<JsonNode> response = http.get()
                    .uri(b -> b.path("/sync/history").queryParam("page", wanted).queryParam("limit", TRAKT_PAGE_LIMIT).build())
                    .retrieve().toEntity(JsonNode.class);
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
        return cursor;
    }

    /**
     * When Trakt's watched history last changed, plus today's date for one full read a day in any case. Null when Trakt
     * does not say.
     */
    private static String traktCursor(RestClient http) {
        try {
            JsonNode r = http.get().uri("/sync/last_activities").retrieve().body(JsonNode.class);
            String movies = text(object(r, "movies"), "watched_at"), episodes = text(object(r, "episodes"), "watched_at");
            return movies == null || episodes == null ? null : LocalDate.now(ZoneOffset.UTC) + "|" + movies + "|" + episodes;
        } catch (RestClientResponseException e) {
            return null;
        }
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

    /** False when the tracker does not take this title; it is not offered again until there is newer progress. */
    private boolean pause(RestClient http, Connection c, ProgressState p) {
        var parsed = CanonicalKeys.parse(p.canonicalKey());
        if (parsed == null || parsed.season() == null) return false;
        Map<String, Object> ids = schemeIds(parsed.scheme(), parsed.id());
        if (ids.isEmpty()) return false;
        boolean trakt = c.type().equals("TRAKT");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("progress", p.progressPct());
        body.put("app_version", trakt ? "1.0.0" : "1.0");
        body.put("app_date", LocalDate.now().toString());
        body.put("show", Map.of("ids", ids));
        body.put("episode", Map.of("season", parsed.season(), "number", parsed.episode()));
        try {
            var post = http.post();
            (trakt ? post.uri("/scrobble/pause") : post.uri(b -> simklUri(b, "/scrobble/pause"))).body(body).retrieve().toBodilessEntity();
            return true;
        } catch (HttpClientErrorException e) {
            // 401 and 429 are about the account. Anything else is about this title, and would fail the same way every time.
            if (e.getStatusCode().value() == 401 || e.getStatusCode().value() == 429) throw e;
            return false;
        }
    }

    // ------------------------------------------------------------------ SIMKL

    private URI simklUri(UriBuilder b, String path) {
        return b.path(path).queryParam("client_id", simklId).queryParam("app-name", "scrosync").queryParam("app-version", "1.0").build();
    }

    /** Returns the new cursor, or null when nothing changed. */
    private String simklPull(RestClient http, Connection c, UUID user, List<Scrobble> imports,
                             Map<String, OffsetDateTime> importedLatest, Map<String, Double> pulledProgress, int[] skipped) {
        String all = text(http.get().uri(b -> simklUri(b, "/sync/activities")).retrieve().body(JsonNode.class), "all");
        if (all == null || all.isBlank() || all.equals(c.syncCursor())) return null;
        Map<String, Scrobble> latest = new LinkedHashMap<>();
        JsonNode root = http.get().uri(b -> {
            b.queryParam("extended", "full").queryParam("episode_watched_at", "yes").queryParam("include_all_episodes", "original");
            if (c.syncCursor() != null && !c.syncCursor().isBlank()) b.queryParam("date_from", c.syncCursor());
            return simklUri(b, "/sync/all-items");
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
        for (var e : latest.entrySet()) {
            imports.add(e.getValue());
            if (e.getValue().at() != null) importedLatest.put(e.getKey(), e.getValue().at());
        }
        try {
            JsonNode playback = http.get().uri(b -> simklUri(b, "/sync/playback/episodes")).retrieve().body(JsonNode.class);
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
        return all;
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
        } catch (HttpClientErrorException.BadRequest e) {
            // AniList answers 400 "Invalid token", not 401, once a token has expired or was revoked.
            throw e.getResponseBodyAsString().contains("Invalid token") ? signInAgain() : e;
        }
        if (viewer == null) return;
        String query = """
                query ($userId: Int) {
                  MediaListCollection(userId: $userId, type: ANIME) {
                    lists {
                      entries {
                        id status progress updatedAt completedAt { year month day }
                        media { id title { english romaji } episodes }
                      }
                    }
                  }
                }
                """;
        JsonNode data = http.post().body(Map.of("query", query, "variables", Map.of("userId", viewer))).retrieve().body(JsonNode.class);
        JsonNode collection = object(object(data, "data"), "MediaListCollection");
        if (collection == null) return;
        JsonNode lists = collection.get("lists");
        if (lists == null || !lists.isArray()) return;
        Map<Integer, Integer> watchedHere = episodeCounts(connections.completedKeys(user));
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
                // Not more than ScroSync has, so perhaps ScroSync's own count, which does not say which episodes it means.
                if (progress <= watchedHere.getOrDefault(tmdb, 0)) continue;
                var epMeta = metadata.get(user, tmdb, "tv").orElse(null);
                if (epMeta == null || epMeta.episodes().isEmpty()) {
                    skipped[0]++;
                    continue;
                }
                List<MetadataService.Episode> regular = epMeta.episodes().stream()
                        .filter(e -> e.season() > 0).sorted(Comparator.comparingInt(MetadataService.Episode::season)
                                .thenComparingInt(MetadataService.Episode::episode)).limit(progress).toList();
                OffsetDateTime at = anilistTime(entry);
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

    /** The day the show was completed if AniList knows all of it, otherwise the entry's last change (epoch seconds). */
    private static OffsetDateTime anilistTime(JsonNode entry) {
        JsonNode day = object(entry, "completedAt");
        Integer year = intValue(day, "year"), month = intValue(day, "month"), date = intValue(day, "day");
        OffsetDateTime completed = year == null || month == null || date == null ? null
                : parseTime("%04d-%02d-%02dT00:00:00Z".formatted(year, month, date));
        long updated = entry.path("updatedAt").asLong(0);
        if (completed != null || updated <= 0) return completed;
        return OffsetDateTime.ofInstant(Instant.ofEpochSecond(updated), ZoneOffset.UTC);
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

    private static final String SEARCH = "query ($q: String) { Media(search: $q, type: ANIME) { id episodes title { english romaji } mediaListEntry { progress } } }";
    private static final String SAVE = "mutation ($id: Int, $p: Int) { SaveMediaListEntry(mediaId: $id, progress: $p) { id } }";

    /** Regular episodes watched per TMDB show; specials do not count towards AniList progress. */
    private static Map<Integer, Integer> episodeCounts(List<CompletedKey> keys) {
        Map<Integer, Integer> counts = new TreeMap<>();
        for (var k : keys) {
            Integer show = regularEpisodeOf(k);
            if (show != null) counts.merge(show, 1, Integer::sum);
        }
        return counts;
    }

    /** The TMDB show id when the key is a regular episode with a TMDB id, otherwise null. */
    private static Integer regularEpisodeOf(CompletedKey k) {
        var p = CanonicalKeys.parse(k.canonicalKey());
        return p != null && p.scheme().equals("tmdb") && p.season() != null && p.season() > 0 ? Integer.valueOf(p.id()) : null;
    }

    /**
     * AniList is anime-only and has no TMDB ids: a show is pushed only when AniList's top search hit has exactly the
     * same English or romaji title as TMDB. Progress is the number of episodes completed in ScroSync, and only ever
     * raised: the user may have watched more elsewhere. Returns how many shows were changed.
     */
    private int anilist(RestClient http, Connection c, List<CompletedKey> fresh, UUID user, int[] skipped) {
        Map<Integer, Integer> progress = episodeCounts(connections.completedKeys(user));
        Map<Integer, Map<String, OffsetDateTime>> touched = new TreeMap<>();
        for (var k : fresh) {
            Integer show = regularEpisodeOf(k);
            if (show != null) touched.computeIfAbsent(show, x -> new HashMap<>()).put(k.canonicalKey(), k.lastWatchedAt());
        }
        int exported = 0;
        for (var e : touched.entrySet()) {
            String title = metadata.get(user, e.getKey(), "tv").map(MetadataService.Metadata::title).orElse(null);
            if (title == null) {
                // The app may still send this show's details, so it stays open for the next sync.
                skipped[0]++;
                continue;
            }
            JsonNode hit = anilistSearch(http, title);
            if (title.equalsIgnoreCase(hit.path("title").path("english").asString("")) || title.equalsIgnoreCase(hit.path("title").path("romaji").asString(""))) {
                int watched = Math.min(progress.getOrDefault(e.getKey(), 0), hit.path("episodes").asInt(Integer.MAX_VALUE));
                if (watched > hit.path("mediaListEntry").path("progress").asInt(0)) {
                    http.post().body(Map.of("query", SAVE, "variables", Map.of("id", hit.path("id").asInt(), "p", watched))).retrieve().toBodilessEntity();
                    exported++;
                }
            } else {
                skipped[0]++;
            }
            connections.recordWatched(c.id(), e.getValue());
        }
        return exported;
    }

    private static JsonNode anilistSearch(RestClient http, String title) {
        try {
            return http.post().body(Map.of("query", SEARCH, "variables", Map.of("q", title))).retrieve().body(JsonNode.class).path("data").path("Media");
        } catch (HttpClientErrorException.NotFound e) {
            // AniList answers 404 when nothing matches, which is normal for a show that is not anime.
            return MissingNode.getInstance();
        }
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
        String imdb = MediaServerConnector.imdb(text(ids, "imdb"));
        Integer tvdb = intValue(ids, "tvdb");
        String key = CanonicalKeys.of(type, tmdb, imdb, tvdb, season, episode);
        return CanonicalKeys.parse(key) == null ? null : key;
    }

    private static Map<String, Object> schemeIds(String scheme, String id) {
        return switch (scheme) {
            case "tmdb" -> Map.of("tmdb", Integer.parseInt(id));
            case "imdb" -> Map.of("imdb", id);
            case "tvdb" -> Map.of("tvdb", Integer.parseInt(id));
            default -> Map.of();
        };
    }

    static OffsetDateTime parseTime(String value) {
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
