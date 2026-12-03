package com.streamsync.integrations;

import com.streamsync.integrations.ConnectionService.Connection;
import com.streamsync.integrations.ConnectionService.SyncReport;
import com.streamsync.integrations.KeyResolver.Ids;
import com.streamsync.sync.ScrobbleService;
import com.streamsync.sync.ScrobbleService.Action;
import com.streamsync.sync.ScrobbleService.Scrobble;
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
 * Plex Media Server (official, self-hosted) plus plex.tv PIN sign-in. Pull: items with viewCount > 0 become plays at
 * lastViewedAt. Push: completed-in-StreamSync but unwatched items are scrobbled via /:/scrobble, and titles unwatched in
 * StreamSync since Plex's last view are /:/unscrobble'd.
 */
@Component
class PlexConnector {

    record Pin(long id, String code, String authUrl) {}

    private final ScrobbleService scrobbles;
    private final KeyResolver resolver;
    private final ConnectionService connections;
    private final CredentialCipher cipher;
    private final String plexTv;

    PlexConnector(ScrobbleService scrobbles, KeyResolver resolver, ConnectionService connections, CredentialCipher cipher,
                  @Value("${streamsync.plex.tv-url:https://plex.tv}") String plexTv) {
        this.scrobbles = scrobbles;
        this.resolver = resolver;
        this.connections = connections;
        this.cipher = cipher;
        this.plexTv = plexTv;
    }

    Pin createPin() {
        String client = cipher.installationId();
        var pin = plexTv().post().uri("/api/v2/pins?strong=true").retrieve().body(JsonNode.class);
        String code = pin.path("code").asString();
        String url = "https://app.plex.tv/auth#?clientID=" + client + "&code=" + code + "&context%5Bdevice%5D%5Bproduct%5D=StreamSync";
        return new Pin(pin.path("id").asLong(), code, url);
    }

    /** The account token once the user approved the PIN in the browser; null while pending. */
    String pinToken(long id) {
        var pin = plexTv().get().uri("/api/v2/pins/{id}", id).retrieve().body(JsonNode.class);
        return Webhooks.str(pin.path("authToken"));
    }

    private RestClient plexTv() {
        return Http.client(plexTv, Map.of("X-Plex-Product", "StreamSync", "X-Plex-Client-Identifier", cipher.installationId()));
    }

    SyncReport sync(UUID user, Connection c, JsonNode creds) {
        RestClient http = Http.client(c.baseUrl(), Map.of("X-Plex-Token", creds.path("token").asString()));
        List<Scrobble> plays = new ArrayList<>();
        Map<String, String> unwatched = new HashMap<>();
        Map<String, OffsetDateTime> unwatchedHere = c.exports() ? scrobbles.manuallyUnwatched(user) : Map.of();
        Map<String, String> toUnscrobble = new HashMap<>();
        int skipped = 0;
        for (var section : http.get().uri("/library/sections").retrieve().body(JsonNode.class).path("MediaContainer").path("Directory")) {
            String sectionKey = section.path("key").asString();
            String type = section.path("type").asString();
            if (type.equals("movie")) {
                for (var m : all(http, sectionKey, 1)) {
                    var g = guids(m);
                    var key = resolver.resolve(new Ids("movie", g.tmdb, g.imdb, g.tvdb, null, null, false, null));
                    if (key.isEmpty()) skipped++;
                    else track(m, key.get(), plays, unwatched, unwatchedHere, toUnscrobble);
                }
            } else if (type.equals("show")) {
                Map<String, Guids> shows = new HashMap<>();
                for (var s : all(http, sectionKey, 2)) shows.put(s.path("ratingKey").asString(), guids(s));
                for (var e : all(http, sectionKey, 4)) {
                    var g = shows.get(e.path("grandparentRatingKey").asString());
                    var key = g == null ? java.util.Optional.<String>empty()
                            : resolver.resolve(new Ids("episode", g.tmdb, g.imdb, g.tvdb, Webhooks.integer(e.path("parentIndex")), Webhooks.integer(e.path("index")), false, null));
                    if (key.isEmpty()) skipped++;
                    else track(e, key.get(), plays, unwatched, unwatchedHere, toUnscrobble);
                }
            }
        }
        int imported = c.imports() && !plays.isEmpty()
                ? (int) scrobbles.apply(user, plays).stream().filter(r -> r.status().equals("RECORDED")).count() : 0;
        int exported = 0;
        if (c.exports()) {
            for (var done : connections.completedKeys(user)) {
                String ratingKey = unwatched.get(done.canonicalKey());
                if (ratingKey == null) continue;
                scrobbles.suppressEcho(user, "plex", done.canonicalKey());
                http.get().uri(b -> b.path("/:/scrobble").queryParam("identifier", "com.plexapp.plugins.library").queryParam("key", ratingKey).build())
                        .retrieve().toBodilessEntity();
                exported++;
            }
            for (var e : toUnscrobble.entrySet()) {
                scrobbles.suppressEcho(user, "plex", e.getKey());
                http.get().uri(b -> b.path("/:/unscrobble").queryParam("identifier", "com.plexapp.plugins.library").queryParam("key", e.getValue()).build())
                        .retrieve().toBodilessEntity();
                exported++;
            }
        }
        return new SyncReport(imported, exported, skipped, "OK");
    }

    private static void track(JsonNode item, String key, List<Scrobble> plays, Map<String, String> unwatched,
                              Map<String, OffsetDateTime> unwatchedHere, Map<String, String> toUnscrobble) {
        if (item.path("viewCount").asInt(0) > 0) {
            long at = item.path("lastViewedAt").asLong(0);
            var override = unwatchedHere.get(key);
            if (override != null && override.toEpochSecond() > at) {
                toUnscrobble.put(key, item.path("ratingKey").asString());
                return;
            }
            plays.add(new Scrobble("plex", key, Action.WATCHED, 100.0,
                    at > 0 ? OffsetDateTime.ofInstant(Instant.ofEpochSecond(at), ZoneOffset.UTC) : null, Webhooks.str(item.path("title")),
                    at > 0 ? "exact" : "unknown"));
        } else {
            unwatched.put(key, item.path("ratingKey").asString());
        }
    }

    private static Iterable<JsonNode> all(RestClient http, String section, int type) {
        return http.get().uri(b -> b.path("/library/sections/{key}/all").queryParam("type", type).queryParam("includeGuids", 1).build(section))
                .retrieve().body(JsonNode.class).path("MediaContainer").path("Metadata");
    }

    private record Guids(Integer tmdb, String imdb, Integer tvdb) {}

    private static Guids guids(JsonNode item) {
        Integer tmdb = null, tvdb = null;
        String imdb = null;
        for (var g : item.path("Guid")) {
            String id = g.path("id").asString();
            if (id.startsWith("imdb://")) imdb = id.substring(7);
            else if (id.startsWith("tmdb://")) tmdb = Webhooks.integer(tools.jackson.databind.node.StringNode.valueOf(id.substring(7)));
            else if (id.startsWith("tvdb://")) tvdb = Webhooks.integer(tools.jackson.databind.node.StringNode.valueOf(id.substring(7)));
        }
        return new Guids(tmdb, imdb, tvdb);
    }
}
