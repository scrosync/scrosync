package com.scrosync.stremio;

import com.scrosync.ApiException;
import com.scrosync.catalog.MetadataService;
import com.scrosync.integrations.ConnectionService;
import com.scrosync.integrations.ConnectionService.ProgressState;
import com.scrosync.integrations.ConnectionService.SyncReport;
import com.scrosync.integrations.Http;
import com.scrosync.integrations.KeyResolver;
import com.scrosync.integrations.KeyResolver.Ids;
import com.scrosync.sync.CanonicalKeys;
import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Action;
import com.scrosync.sync.ScrobbleService.Scrobble;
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
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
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

    /** Give up on Cinemeta for this sync after this many unanswered requests. */
    private static final int MAX_CINEMETA_FAILURES = 3;

    private final String apiUrl;
    private final String linkUrl;
    private final String cinemetaUrl;
    private final ScrobbleService scrobbles;
    private final KeyResolver resolver;
    private final ConnectionService connections;
    private final MetadataService metadata;

    StremioSync(@Value("${scrosync.stremio.api-url:https://api.strem.io}") String apiUrl,
                @Value("${scrosync.stremio.link-url:https://link.stremio.com}") String linkUrl,
                @Value("${scrosync.stremio.cinemeta-url:https://v3-cinemeta.strem.io}") String cinemetaUrl,
                ScrobbleService scrobbles, KeyResolver resolver, ConnectionService connections, MetadataService metadata) {
        this.apiUrl = apiUrl;
        this.linkUrl = linkUrl;
        this.cinemetaUrl = cinemetaUrl;
        this.scrobbles = scrobbles;
        this.resolver = resolver;
        this.connections = connections;
        this.metadata = metadata;
    }

    public Link createLink() {
        var r = Http.client(linkUrl, Map.of()).get().uri("/api/v2/create?type=Create").retrieve().body(JsonNode.class).path("result");
        return new Link(r.path("code").asString(), r.path("link").asString());
    }

    /** The authKey once the user confirmed the code at link.stremio.com while signed in; empty while pending. */
    public Optional<String> readLink(String code) {
        var r = Http.client(linkUrl, Map.of()).get().uri(b -> b.path("/api/v2/read").queryParam("type", "Read").queryParam("code", code).build())
                .retrieve().body(JsonNode.class).path("result");
        return Optional.ofNullable(r.path("authKey").isString() ? r.path("authKey").asString() : null);
    }

    public SyncReport sync(UUID user, ConnectionService.Connection c, JsonNode creds) {
        String authKey = creds.path("authKey").asString();
        RestClient api = Http.client(apiUrl, Map.of()), cinemeta = Http.client(cinemetaUrl, Map.of());
        var items = result(api.post().uri("/api/datastoreGet")
                .body(Map.of("authKey", authKey, "collection", "libraryItem", "ids", List.of(), "all", true)).retrieve());
        Map<String, OffsetDateTime> completed = new HashMap<>();
        if (c.exports()) connections.completedKeys(user).forEach(k -> completed.put(k.canonicalKey(), k.lastWatchedAt()));
        Map<String, OffsetDateTime> unwatchedHere = c.exports() ? scrobbles.manuallyUnwatched(user) : Map.of();
        Map<String, ProgressState> progressHere = new HashMap<>();
        if (c.exports()) connections.inProgressEpisodes(user).forEach(p -> progressHere.put(p.canonicalKey(), p));

        List<Scrobble> imports = new ArrayList<>();
        List<JsonNode> changes = new ArrayList<>();
        int skipped = 0, cinemetaFailures = 0;
        for (var item : items) {
            String id = item.path("_id").asString();
            String type = item.path("type").asString();
            if (!id.matches("tt\\d{1,12}")) continue;
            var state = item.path("state");
            OffsetDateTime last = time(state.path("lastWatched"));
            if (type.equals("movie")) {
                var key = resolver.resolve(user, new Ids("movie", null, id, null, null, null, false, null));
                if (key.isEmpty()) { skipped++; continue; }
                boolean watched = state.path("timesWatched").asInt(0) > 0 || state.path("flaggedWatched").asInt(0) > 0;
                OffsetDateTime override = unwatchedHere.get(key.get());
                boolean cleared = watched && override != null && (last == null || !last.isAfter(override));
                if (watched && !cleared) imports.add(new Scrobble("stremio", key.get(), Action.WATCHED, 100.0, last, item.path("name").asString(), "unknown"));
                else if (!watched && progress(state) != null) imports.add(new Scrobble("stremio", key.get(), Action.PAUSE, progress(state), last, item.path("name").asString(), "unknown"));
                if (cleared) {
                    var copy = (ObjectNode) item.deepCopy();
                    var s = (ObjectNode) copy.path("state");
                    s.put("timesWatched", 0);
                    s.put("flaggedWatched", 0);
                    s.remove("lastWatched");
                    copy.put("_mtime", Instant.now().toString());
                    changes.add(copy);
                } else if (!watched && completed.containsKey(key.get())) {
                    var copy = (ObjectNode) item.deepCopy();
                    var s = (ObjectNode) copy.path("state");
                    s.put("timesWatched", Math.max(1, s.path("timesWatched").asInt(0)));
                    s.put("flaggedWatched", 1);
                    s.put("lastWatched", iso(completed.get(key.get())));
                    copy.put("_mtime", Instant.now().toString());
                    changes.add(copy);
                }
            } else if (type.equals("series")) {
                var show = resolver.resolve(user, new Ids("show", null, id, null, null, null, false, null));
                if (show.isEmpty()) { skipped++; continue; }
                JsonNode videos = null;
                if (cinemetaFailures < MAX_CINEMETA_FAILURES) {
                    try {
                        videos = cinemeta.get().uri("/meta/series/{id}.json", id).retrieve().body(JsonNode.class);
                    } catch (RestClientException e) {
                        // One series without details must not stop the rest. An error status still means Cinemeta is there.
                        if (!(e instanceof RestClientResponseException)) cinemetaFailures++;
                    }
                }
                if (videos == null) { skipped++; continue; }
                List<String> videoIds = new ArrayList<>();
                Map<String, String> keys = new HashMap<>();
                for (var v : videos.path("meta").path("videos")) {
                    videoIds.add(v.path("id").asString());
                    keys.put(v.path("id").asString(), show.get() + ":s" + v.path("season").asInt(-1) + ":e" + v.path("episode").asInt(-1));
                }
                String serialized = Optional.ofNullable(state.path("watched").asString(null)).filter(s -> !s.isBlank()).orElse(null);
                Optional<WatchedBitField> decoded = serialized == null ? Optional.of(WatchedBitField.empty(videoIds)) : WatchedBitField.decode(serialized, videoIds);
                if (decoded.isEmpty()) {
                    // shortcut: an unknown anchor means the bits cannot be aligned; skip rather than guess.
                    log.debug("Stremio watched bitfield could not be aligned; skipped");
                    skipped++;
                    continue;
                }
                var bits = decoded.get();
                var updated = bits;
                for (String videoId : videoIds) {
                    String key = keys.get(videoId);
                    if (CanonicalKeys.parse(key) == null) continue;
                    if (bits.watched(videoId)) {
                        if (unwatchedHere.containsKey(key)) {
                            // Explicit ScroSync unwatch wins over Stremio's unknown-time watched bit.
                            updated = updated.without(videoId);
                        } else {
                            imports.add(new Scrobble("stremio", key, Action.WATCHED, 100.0, last, item.path("name").asString(), "unknown"));
                        }
                    } else if (completed.containsKey(key)) {
                        updated = updated.with(videoId);
                    } else if (videoId.equals(state.path("video_id").asString(null)) && progress(state) != null) {
                        imports.add(new Scrobble("stremio", key, Action.PAUSE, progress(state), last, item.path("name").asString(), "unknown"));
                    }
                }
                // Stremio stores only ONE active resume video per series. Push the most recent ScroSync in-progress
                // episode when it is newer than the item's current lastWatched, using TMDB episode runtime for duration.
                ProgressState pushProgress = null;
                String pushVideoId = null;
                for (String videoId : videoIds) {
                    String key = keys.get(videoId);
                    ProgressState candidate = progressHere.get(key);
                    if (candidate == null || updated.watched(videoId) || completed.containsKey(key)) continue;
                    if (pushProgress == null || (candidate.lastWatchedAt() != null
                            && (pushProgress.lastWatchedAt() == null || candidate.lastWatchedAt().isAfter(pushProgress.lastWatchedAt())))) {
                        pushProgress = candidate;
                        pushVideoId = videoId;
                    }
                }
                Long runtimeMs = pushProgress == null ? null : episodeRuntimeMs(user, pushProgress.canonicalKey());
                OffsetDateTime currentLast = last;
                boolean resume = pushProgress != null && runtimeMs != null && runtimeMs > 0
                        && (currentLast == null || pushProgress.lastWatchedAt() == null || pushProgress.lastWatchedAt().isAfter(currentLast));
                long offset = resume ? Math.max(1, Math.round(runtimeMs * Math.min(100.0, pushProgress.progressPct()) / 100.0)) : 0;
                // Stremio may round the time it stores, so compare the position too: an unchanged item is not written again.
                if (resume && pushVideoId.equals(state.path("video_id").asString(null)) && offset == state.path("timeOffset").asLong(0)) resume = false;
                if (updated != bits || resume) {
                    var copy = (ObjectNode) item.deepCopy();
                    ((ObjectNode) copy.path("state")).put("watched", updated.encode());
                    if (resume) {
                        ((ObjectNode) copy.path("state")).put("video_id", pushVideoId);
                        ((ObjectNode) copy.path("state")).put("timeOffset", offset);
                        ((ObjectNode) copy.path("state")).put("duration", runtimeMs);
                        if (pushProgress.lastWatchedAt() != null) ((ObjectNode) copy.path("state")).put("lastWatched", iso(pushProgress.lastWatchedAt()));
                    }
                    copy.put("_mtime", Instant.now().toString());
                    changes.add(copy);
                }
            }
        }
        int imported = c.imports() && !imports.isEmpty()
                ? (int) scrobbles.apply(user, imports).stream().filter(r -> r.status().equals("RECORDED")).count() : 0;
        if (!changes.isEmpty()) {
            result(api.post().uri("/api/datastorePut").body(Map.of("authKey", authKey, "collection", "libraryItem", "changes", changes)).retrieve());
        }
        return new SyncReport(imported, changes.size(), skipped, "OK");
    }

    /** Stremio reports a failure, such as an ended session, as status 200 with an "error" instead of a "result". */
    private static JsonNode result(RestClient.ResponseSpec response) {
        var body = response.body(JsonNode.class);
        if (body == null || body.hasNonNull("error")) throw new ApiException(HttpStatus.BAD_GATEWAY, "UPSTREAM_ERROR");
        return body.path("result");
    }

    /** Episode runtime in milliseconds from client-cached TMDB metadata (Stremio only stores one resume video). */
    private Long episodeRuntimeMs(UUID user, String canonicalKey) {
        var p = CanonicalKeys.parse(canonicalKey);
        if (p == null || !p.kind().equals("show") || p.season() == null || p.episode() == null || !p.scheme().equals("tmdb")) return null;
        int showId;
        try {
            showId = Integer.parseInt(p.id());
        } catch (NumberFormatException e) {
            return null;
        }
        var md = metadata.get(user, showId, "tv").orElse(null);
        if (md == null) return null;
        for (var ep : md.episodes()) {
            if (ep.season() == p.season() && ep.episode() == p.episode() && ep.runtime() != null && ep.runtime() > 0) {
                return ep.runtime() * 60_000L;
            }
        }
        return null;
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
