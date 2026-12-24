package com.scrosync.integrations;

import com.scrosync.integrations.ConnectionService.Connection;
import com.scrosync.integrations.ConnectionService.ProgressState;
import com.scrosync.integrations.ConnectionService.Push;
import com.scrosync.integrations.ConnectionService.SyncReport;
import com.scrosync.integrations.KeyResolver.Ids;
import com.scrosync.sync.CanonicalKeys;
import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Action;
import com.scrosync.sync.ScrobbleService.Scrobble;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;

/**
 * Plex Media Server (official, self-hosted) plus plex.tv PIN sign-in. Two-way sync:
 * pull played movies/episodes and episode resume points; push completed/unwatched items and episode resume positions.
 * Push records suppress echoes on the next pull.
 */
@Component
class PlexConnector {

    private static final int PAGE = 500;

    record Pin(long id, String code, String authUrl) {}

    private record TrackContext(List<Scrobble> plays, List<Scrobble> progressPlays, Map<String, String> unwatched,
                                Map<String, Long> durations, Map<String, Double> serverProgress,
                                Map<String, Push> pushes, Map<String, ProgressState> progressHere,
                                Map<String, OffsetDateTime> unwatchedHere, Map<String, String> toUnscrobble,
                                UUID user, String source) {}

    private final ScrobbleService scrobbles;
    private final KeyResolver resolver;
    private final ConnectionService connections;
    private final CredentialCipher cipher;
    private final AddressGuard guard;
    private final String plexTv;

    PlexConnector(ScrobbleService scrobbles, KeyResolver resolver, ConnectionService connections, CredentialCipher cipher, AddressGuard guard,
                  @Value("${scrosync.plex.tv-url:https://plex.tv}") String plexTv) {
        this.scrobbles = scrobbles;
        this.resolver = resolver;
        this.connections = connections;
        this.cipher = cipher;
        this.guard = guard;
        this.plexTv = plexTv;
    }

    Pin createPin(UUID user) {
        String client = cipher.plexClientId(user);
        var pin = plexTv(client).post().uri("/api/v2/pins?strong=true").retrieve().body(JsonNode.class);
        String code = pin.path("code").asString();
        String url = "https://app.plex.tv/auth#?clientID=" + client + "&code=" + code + "&context%5Bdevice%5D%5Bproduct%5D=ScroSync";
        return new Pin(pin.path("id").asLong(), code, url);
    }

    /** The account token once the user approved the PIN in the browser; null while pending. */
    String pinToken(UUID user, long id) {
        var pin = plexTv(cipher.plexClientId(user)).get().uri("/api/v2/pins/{id}", id).retrieve().body(JsonNode.class);
        return Webhooks.str(pin.path("authToken"));
    }

    private RestClient plexTv(String client) {
        return Http.client(plexTv, Map.of("X-Plex-Product", "ScroSync", "X-Plex-Client-Identifier", client));
    }

    SyncReport sync(UUID user, Connection c, JsonNode creds) {
        RestClient http = Http.client(c.baseUrl(), Map.of("X-Plex-Token", creds.path("token").asString()), guard::check);
        Map<String, Push> pushes = connections.pushes(c.id());
        Map<String, ProgressState> progressHere = new HashMap<>();
        if (c.exports()) connections.inProgressEpisodes(user).forEach(p -> progressHere.put(p.canonicalKey(), p));
        Map<String, OffsetDateTime> unwatchedHere = c.exports() ? scrobbles.manuallyUnwatched(user) : Map.of();
        TrackContext ctx = new TrackContext(new ArrayList<>(), new ArrayList<>(), new HashMap<>(), new HashMap<>(),
                new HashMap<>(), pushes, progressHere, unwatchedHere, new HashMap<>(), user, "plex");
        int skipped = 0;
        for (var section : http.get().uri("/library/sections").retrieve().body(JsonNode.class).path("MediaContainer").path("Directory")) {
            String sectionKey = section.path("key").asString();
            String type = section.path("type").asString();
            if (type.equals("movie")) {
                for (var m : all(http, sectionKey, 1)) {
                    var g = guids(m);
                    var key = resolver.resolve(user, new Ids("movie", g.tmdb, g.imdb, g.tvdb, null, null, false, null))
                            .filter(k -> CanonicalKeys.parse(k) != null);
                    if (key.isEmpty()) skipped++;
                    else track(m, key.get(), ctx, false);
                }
            } else if (type.equals("show")) {
                Map<String, Guids> shows = new HashMap<>();
                for (var s : all(http, sectionKey, 2)) shows.put(s.path("ratingKey").asString(), guids(s));
                for (var e : all(http, sectionKey, 4)) {
                    var g = shows.get(e.path("grandparentRatingKey").asString());
                    var key = g == null ? java.util.Optional.<String>empty()
                            : resolver.resolve(user, new Ids("episode", g.tmdb, g.imdb, g.tvdb, Webhooks.integer(e.path("parentIndex")), Webhooks.integer(e.path("index")), false, null))
                                    .filter(k -> CanonicalKeys.parse(k) != null);
                    if (key.isEmpty()) skipped++;
                    else track(e, key.get(), ctx, true);
                }
            }
        }
        List<Scrobble> imports = new ArrayList<>(ctx.plays());
        imports.addAll(ctx.progressPlays());
        int imported = c.imports() && !imports.isEmpty()
                ? (int) scrobbles.apply(user, imports).stream().filter(r -> r.status().equals("RECORDED")).count() : 0;
        int exported = 0;
        if (c.exports()) {
            for (var done : connections.completedKeys(user)) {
                String ratingKey = ctx.unwatched().get(done.canonicalKey());
                if (ratingKey == null) continue;
                scrobbles.suppressEcho(user, "plex", done.canonicalKey());
                // First, because Plex may mark the title although its answer gets lost. A title it did not mark is sent again.
                connections.recordPush(c.id(), done.canonicalKey(), "WATCHED", done.lastWatchedAt());
                http.get().uri(b -> b.path("/:/scrobble").queryParam("identifier", "com.plexapp.plugins.library").queryParam("key", ratingKey).build())
                        .retrieve().toBodilessEntity();
                exported++;
            }
            for (var e : ctx.toUnscrobble().entrySet()) {
                scrobbles.suppressEcho(user, "plex", e.getKey());
                http.get().uri(b -> b.path("/:/unscrobble").queryParam("identifier", "com.plexapp.plugins.library").queryParam("key", e.getValue()).build())
                        .retrieve().toBodilessEntity();
                connections.recordPush(c.id(), e.getKey(), "UNWATCHED", null);
                exported++;
            }
            // Episode resume points: Plex clients persist position with /:/progress (time in milliseconds).
            for (var mine : progressHere.values()) {
                String ratingKey = ctx.unwatched().get(mine.canonicalKey());
                Long duration = ctx.durations().get(mine.canonicalKey());
                if (ratingKey == null || duration == null || duration <= 0) continue;
                double current = ctx.serverProgress().getOrDefault(mine.canonicalKey(), 0.0);
                if (mine.progressPct() <= current + 1.0) continue;
                long time = Math.max(1, Math.round(duration * Math.min(100.0, mine.progressPct()) / 100.0));
                scrobbles.suppressEcho(user, "plex", mine.canonicalKey());
                http.get().uri(b -> b.path("/:/progress")
                                .queryParam("key", ratingKey)
                                .queryParam("identifier", "com.plexapp.plugins.library")
                                .queryParam("time", time)
                                .queryParam("state", "stopped").build())
                        .retrieve().toBodilessEntity();
                connections.recordPush(c.id(), mine.canonicalKey(), "PROGRESS", mine.lastWatchedAt());
                exported++;
            }
        }
        return new SyncReport(imported, exported, skipped, "OK");
    }

    private void track(JsonNode item, String key, TrackContext ctx, boolean episode) {
        String ratingKey = item.path("ratingKey").asString();
        long last = item.path("lastViewedAt").asLong(0);
        OffsetDateTime at = last > 0 ? OffsetDateTime.ofInstant(Instant.ofEpochSecond(last), ZoneOffset.UTC) : null;
        Push push = ctx.pushes().get(key);
        if (item.path("viewCount").asInt(0) > 0) {
            var override = ctx.unwatchedHere().get(key);
            if (override != null && (at == null || override.toEpochSecond() > last)) {
                ctx.toUnscrobble().put(key, ratingKey);
                return;
            }
            if (push != null && "WATCHED".equals(push.action()) && (at == null || near(at, push.pushedAt()))) {
                return;
            }
            ctx.plays().add(new Scrobble(ctx.source(), key, Action.WATCHED, 100.0, at,
                    Webhooks.str(item.path("title")), at != null ? "exact" : "unknown"));
            return;
        }
        ctx.unwatched().put(key, ratingKey);
        long duration = item.path("duration").asLong(0);
        long offset = item.path("viewOffset").asLong(0);
        if (duration > 0) ctx.durations().put(key, duration);
        if (episode && offset > 0 && duration > 0) {
            double pct = Math.min(100.0, offset * 100.0 / duration);
            ctx.serverProgress().put(key, pct);
            ProgressState mine = ctx.progressHere().get(key);
            boolean progressEcho = push != null && "PROGRESS".equals(push.action()) && mine != null
                    && Math.abs(mine.progressPct() - pct) < 2.0 && near(push.pushedAt(), OffsetDateTime.now());
            if (!progressEcho && !scrobbles.completed(ctx.user(), key)) {
                ctx.progressPlays().add(new Scrobble(ctx.source(), key, Action.PAUSE, pct, at != null ? at : OffsetDateTime.now(),
                        Webhooks.str(item.path("title")), at != null ? "exact" : "unknown"));
            }
        }
    }

    private static boolean near(OffsetDateTime a, OffsetDateTime b) {
        return a != null && b != null && Math.abs(Duration.between(a, b).toMinutes()) <= 10;
    }

    /** Read in pages, so a big section stays under the size limit of one answer. A server that ignores them sends everything at once. */
    private static List<JsonNode> all(RestClient http, String section, int type) {
        List<JsonNode> items = new ArrayList<>();
        while (true) {
            int start = items.size();
            var page = http.get().uri(b -> b.path("/library/sections/{key}/all").queryParam("type", type).queryParam("includeGuids", 1)
                            .queryParam("X-Plex-Container-Start", start).queryParam("X-Plex-Container-Size", PAGE).build(section))
                    .retrieve().body(JsonNode.class).path("MediaContainer");
            page.path("Metadata").forEach(m -> items.add(Http.only(m, "ratingKey", "grandparentRatingKey", "title", "parentIndex", "index", "Guid",
                    "viewCount", "lastViewedAt", "viewOffset", "duration")));
            if (items.size() == start || items.size() >= page.path("totalSize").asInt(0)) return items;
        }
    }

    private record Guids(Integer tmdb, String imdb, Integer tvdb) {}

    private static Guids guids(JsonNode item) {
        Integer tmdb = null, tvdb = null;
        String imdb = null;
        for (var g : item.path("Guid")) {
            String id = g.path("id").asString();
            if (id.startsWith("imdb://")) imdb = MediaServerConnector.imdb(id.substring(7));
            else if (id.startsWith("tmdb://")) tmdb = Webhooks.integer(tools.jackson.databind.node.StringNode.valueOf(id.substring(7)));
            else if (id.startsWith("tvdb://")) tvdb = Webhooks.integer(tools.jackson.databind.node.StringNode.valueOf(id.substring(7)));
        }
        return new Guids(tmdb, imdb, tvdb);
    }
}
