package com.streamsync.stremio;

import com.streamsync.integrations.ConnectionService;
import com.streamsync.integrations.ConnectionService.SyncReport;
import com.streamsync.integrations.KeyResolver;
import com.streamsync.integrations.KeyResolver.Ids;
import com.streamsync.sync.ScrobbleService;
import com.streamsync.sync.ScrobbleService.Action;
import com.streamsync.sync.ScrobbleService.Scrobble;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Stremio account library sync over Stremio's own API (invariant 1 allows it): link-code sign-in, then datastoreGet /
 * datastorePut on the libraryItem collection. Stremio only says THAT something was watched, so imports use precision
 * "unknown" and only fill gaps: they never add a play to, or move the time of, an item already watched elsewhere.
 * Export only flags items already in the Stremio library (never adds new ones).
 */
@Service
public class StremioSync {

    private static final Logger log = LoggerFactory.getLogger(StremioSync.class);

    public record Link(String code, String link) {}

    private final RestClient api;
    private final RestClient link;
    private final RestClient cinemeta;
    private final ScrobbleService scrobbles;
    private final KeyResolver resolver;
    private final ConnectionService connections;

    StremioSync(@Value("${streamsync.stremio.api-url:https://api.strem.io}") String apiUrl,
                @Value("${streamsync.stremio.link-url:https://link.stremio.com}") String linkUrl,
                @Value("${streamsync.stremio.cinemeta-url:https://v3-cinemeta.strem.io}") String cinemetaUrl,
                ScrobbleService scrobbles, KeyResolver resolver, ConnectionService connections) {
        this.api = RestClient.builder().baseUrl(apiUrl).build();
        this.link = RestClient.builder().baseUrl(linkUrl).build();
        this.cinemeta = RestClient.builder().baseUrl(cinemetaUrl).build();
        this.scrobbles = scrobbles;
        this.resolver = resolver;
        this.connections = connections;
    }

    public Link createLink() {
        var r = link.get().uri("/api/v2/create?type=Create").retrieve().body(JsonNode.class).path("result");
        return new Link(r.path("code").asString(), r.path("link").asString());
    }

    /** The authKey once the user confirmed the code at link.stremio.com while signed in; empty while pending. */
    public Optional<String> readLink(String code) {
        var r = link.get().uri(b -> b.path("/api/v2/read").queryParam("type", "Read").queryParam("code", code).build())
                .retrieve().body(JsonNode.class).path("result");
        return Optional.ofNullable(r.path("authKey").isString() ? r.path("authKey").asString() : null);
    }

    public SyncReport sync(UUID user, ConnectionService.Connection c, JsonNode creds) {
        String authKey = creds.path("authKey").asString();
        var items = api.post().uri("/api/datastoreGet")
                .body(Map.of("authKey", authKey, "collection", "libraryItem", "ids", List.of(), "all", true))
                .retrieve().body(JsonNode.class).path("result");
        Map<String, OffsetDateTime> completed = new HashMap<>();
        if (c.exports()) connections.completedKeys(user).forEach(k -> completed.put(k.canonicalKey(), k.lastWatchedAt()));

        List<Scrobble> imports = new ArrayList<>();
        List<JsonNode> changes = new ArrayList<>();
        int skipped = 0;
        for (var item : items) {
            String id = item.path("_id").asString();
            String type = item.path("type").asString();
            if (!id.startsWith("tt")) continue;
            var state = item.path("state");
            OffsetDateTime last = time(state.path("lastWatched"));
            if (type.equals("movie")) {
                var key = resolver.resolve(new Ids("movie", null, id, null, null, null, false, null));
                if (key.isEmpty()) { skipped++; continue; }
                boolean watched = state.path("timesWatched").asInt(0) > 0 || state.path("flaggedWatched").asInt(0) > 0;
                if (watched) imports.add(new Scrobble("stremio", key.get(), Action.WATCHED, 100.0, last, item.path("name").asString(), "unknown"));
                else if (progress(state) != null) imports.add(new Scrobble("stremio", key.get(), Action.PAUSE, progress(state), last, item.path("name").asString(), "unknown"));
                if (!watched && completed.containsKey(key.get())) {
                    var copy = (ObjectNode) item.deepCopy();
                    var s = (ObjectNode) copy.path("state");
                    s.put("timesWatched", Math.max(1, s.path("timesWatched").asInt(0)));
                    s.put("flaggedWatched", 1);
                    s.put("lastWatched", iso(completed.get(key.get())));
                    copy.put("_mtime", Instant.now().toString());
                    changes.add(copy);
                }
            } else if (type.equals("series")) {
                var show = resolver.resolve(new Ids("show", null, id, null, null, null, false, null));
                if (show.isEmpty()) { skipped++; continue; }
                List<String> videoIds = new ArrayList<>();
                Map<String, int[]> numbers = new HashMap<>();
                for (var v : cinemeta.get().uri("/meta/series/{id}.json", id).retrieve().body(JsonNode.class).path("meta").path("videos")) {
                    videoIds.add(v.path("id").asString());
                    numbers.put(v.path("id").asString(), new int[] {v.path("season").asInt(), v.path("episode").asInt()});
                }
                String serialized = Optional.ofNullable(state.path("watched").asString(null)).filter(s -> !s.isBlank()).orElse(null);
                Optional<WatchedBitField> decoded = serialized == null ? Optional.of(WatchedBitField.empty(videoIds)) : WatchedBitField.decode(serialized, videoIds);
                if (decoded.isEmpty()) {
                    // shortcut: an unknown anchor means the bits cannot be aligned; skip rather than guess.
                    log.info("Stremio watched bitfield for {} could not be aligned; skipped", id);
                    skipped++;
                    continue;
                }
                var bits = decoded.get();
                var updated = bits;
                for (String videoId : videoIds) {
                    int[] se = numbers.get(videoId);
                    String key = show.get() + ":s" + se[0] + ":e" + se[1];
                    if (bits.watched(videoId)) imports.add(new Scrobble("stremio", key, Action.WATCHED, 100.0, last, item.path("name").asString(), "unknown"));
                    else if (completed.containsKey(key)) updated = updated.with(videoId);
                    else if (videoId.equals(state.path("video_id").asString(null)) && progress(state) != null) {
                        imports.add(new Scrobble("stremio", key, Action.PAUSE, progress(state), last, item.path("name").asString(), "unknown"));
                    }
                }
                if (updated != bits) {
                    var copy = (ObjectNode) item.deepCopy();
                    ((ObjectNode) copy.path("state")).put("watched", updated.encode());
                    copy.put("_mtime", Instant.now().toString());
                    changes.add(copy);
                }
            }
        }
        int imported = c.imports() && !imports.isEmpty()
                ? (int) scrobbles.apply(user, imports).stream().filter(r -> r.status().equals("RECORDED")).count() : 0;
        if (!changes.isEmpty()) {
            api.post().uri("/api/datastorePut").body(Map.of("authKey", authKey, "collection", "libraryItem", "changes", changes))
                    .retrieve().toBodilessEntity();
        }
        return new SyncReport(imported, changes.size(), skipped, "OK");
    }

    /** Resume point of the item's current video (timeOffset / duration, both ms); null when not started. */
    private static Double progress(JsonNode state) {
        double offset = state.path("timeOffset").asDouble(0), duration = state.path("duration").asDouble(0);
        return offset > 0 && duration > 0 ? Math.min(100, offset / duration * 100) : null;
    }

    private static OffsetDateTime time(JsonNode n) {
        try {
            return n.isString() ? OffsetDateTime.parse(n.asString()) : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static String iso(OffsetDateTime t) {
        return (t == null ? Instant.now() : t.toInstant()).toString();
    }
}
