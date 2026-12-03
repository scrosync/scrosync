package com.streamsync.integrations;

import com.streamsync.ApiException;
import com.streamsync.integrations.ConnectionService.Connection;
import com.streamsync.integrations.ConnectionService.SyncReport;
import com.streamsync.integrations.KeyResolver.Ids;
import com.streamsync.sync.ScrobbleService;
import com.streamsync.sync.ScrobbleService.Action;
import com.streamsync.sync.ScrobbleService.Scrobble;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;

/**
 * Jellyfin and Emby REST (both official, self-hosted APIs). Pull: played movies and episodes become plays at
 * LastPlayedDate. Push: titles completed in StreamSync but unplayed on the server get marked played and their resume
 * point cleared, and titles explicitly unwatched in StreamSync since the server's last play get unmarked; an echo suppression stops the server's own webhook from bouncing that back as a new play.
 */
@Component
class MediaServerConnector {

    private static final int PAGE = 500;

    private final ScrobbleService scrobbles;
    private final KeyResolver resolver;
    private final ConnectionService connections;

    MediaServerConnector(ScrobbleService scrobbles, KeyResolver resolver, ConnectionService connections) {
        this.scrobbles = scrobbles;
        this.resolver = resolver;
        this.connections = connections;
    }

    SyncReport sync(UUID user, Connection c, JsonNode creds) {
        boolean jellyfin = c.type().equals("JELLYFIN");
        String source = jellyfin ? "jellyfin" : "emby";
        String token = creds.path("token").asString();
        String uid = c.externalUserId();
        if (uid == null) throw new ApiException(HttpStatus.BAD_REQUEST, "EXTERNAL_USER_ID_REQUIRED");
        RestClient http = Http.client(c.baseUrl(), jellyfin
                ? Map.of("Authorization", "MediaBrowser Token=\"" + token + "\"")
                : Map.of("X-Emby-Token", token));
        String itemsPath = jellyfin ? "/Items" : "/Users/" + uid + "/Items";

        List<JsonNode> items = new ArrayList<>();
        for (int start = 0; ; start += PAGE) {
            int from = start;
            var page = http.get().uri(b -> b.path(itemsPath).queryParam("userId", uid).queryParam("Recursive", true)
                    .queryParam("IncludeItemTypes", "Movie,Episode").queryParam("Fields", "ProviderIds")
                    .queryParam("EnableUserData", true).queryParam("StartIndex", from).queryParam("Limit", PAGE).build())
                    .retrieve().body(JsonNode.class);
            page.path("Items").forEach(items::add);
            if (page.path("Items").size() < PAGE || items.size() >= page.path("TotalRecordCount").asInt()) break;
        }
        // Episodes carry episode-level provider ids; the show's ids come from the series items.
        Set<String> seriesIds = new LinkedHashSet<>();
        items.stream().filter(i -> "Episode".equals(i.path("Type").asString())).forEach(i -> seriesIds.add(i.path("SeriesId").asString()));
        Map<String, JsonNode> series = new HashMap<>();
        List<String> ids = new ArrayList<>(seriesIds);
        for (int i = 0; i < ids.size(); i += 100) {
            String chunk = String.join(",", ids.subList(i, Math.min(i + 100, ids.size())));
            http.get().uri(b -> b.path(itemsPath).queryParam("userId", uid).queryParam("Ids", chunk).queryParam("Fields", "ProviderIds").build())
                    .retrieve().body(JsonNode.class).path("Items").forEach(s -> series.put(s.path("Id").asString(), s));
        }

        List<Scrobble> plays = new ArrayList<>();
        Map<String, String> unplayed = new HashMap<>();
        // Unwatched in StreamSync after the server's last play: push "unplayed" instead of importing the old play.
        Map<String, OffsetDateTime> unwatchedHere = c.exports() ? scrobbles.manuallyUnwatched(user) : Map.of();
        Map<String, String> toUnplay = new HashMap<>();
        int skipped = 0;
        for (var item : items) {
            boolean episode = "Episode".equals(item.path("Type").asString());
            var provider = (episode ? series.getOrDefault(item.path("SeriesId").asString(), item) : item).path("ProviderIds");
            var key = resolver.resolve(new Ids(episode ? "episode" : "movie", Webhooks.integer(Webhooks.ci(provider, "Tmdb")),
                    Webhooks.str(Webhooks.ci(provider, "Imdb")), Webhooks.integer(Webhooks.ci(provider, "Tvdb")),
                    Webhooks.integer(item.path("ParentIndexNumber")), Webhooks.integer(item.path("IndexNumber")), false, null));
            if (key.isEmpty()) {
                skipped++;
                continue;
            }
            var userData = item.path("UserData");
            if (userData.path("Played").asBoolean(false)) {
                String last = Webhooks.str(userData.path("LastPlayedDate"));
                var override = unwatchedHere.get(key.get());
                if (override != null && (last == null || override.isAfter(OffsetDateTime.parse(last)))) {
                    toUnplay.put(key.get(), item.path("Id").asString());
                    continue;
                }
                plays.add(new Scrobble(source, key.get(), Action.WATCHED, 100.0, last == null ? null : OffsetDateTime.parse(last),
                        Webhooks.str(item.path("Name")), last == null ? "unknown" : "exact"));
            } else {
                unplayed.put(key.get(), item.path("Id").asString());
            }
        }
        int imported = c.imports() && !plays.isEmpty()
                ? (int) scrobbles.apply(user, plays).stream().filter(r -> r.status().equals("RECORDED")).count() : 0;

        int exported = 0;
        if (c.exports()) {
            for (var done : connections.completedKeys(user)) {
                String itemId = unplayed.get(done.canonicalKey());
                if (itemId == null) continue;
                scrobbles.suppressEcho(user, source, done.canonicalKey());
                String played = jellyfin ? "/UserPlayedItems/" + itemId : "/Users/" + uid + "/PlayedItems/" + itemId;
                String userDataPath = jellyfin ? "/UserItems/" + itemId + "/UserData" : "/Users/" + uid + "/Items/" + itemId + "/UserData";
                http.post().uri(b -> b.path(played).queryParam("userId", uid).build()).retrieve().toBodilessEntity();
                http.post().uri(b -> b.path(userDataPath).queryParam("userId", uid).build())
                        .body(Map.of("PlaybackPositionTicks", 0)).retrieve().toBodilessEntity();
                exported++;
            }
            for (var e : toUnplay.entrySet()) {
                scrobbles.suppressEcho(user, source, e.getKey());
                String played = jellyfin ? "/UserPlayedItems/" + e.getValue() : "/Users/" + uid + "/PlayedItems/" + e.getValue();
                http.delete().uri(b -> b.path(played).queryParam("userId", uid).build()).retrieve().toBodilessEntity();
                exported++;
            }
        }
        return new SyncReport(imported, exported, skipped, "OK");
    }
}
