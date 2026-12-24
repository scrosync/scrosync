package com.scrosync.integrations;

import com.scrosync.ApiException;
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
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;

/**
 * Jellyfin and Emby REST (both official, self-hosted APIs). Two-way sync:
 * pull played movies/episodes and episode resume positions; push completed plays, explicit unwatches and episode
 * resume positions. Push records ignore the server's echo on the next pull, so a pushed play is never counted twice.
 */
@Component
class MediaServerConnector {

    private static final int PAGE = 500;
    private static final Duration ECHO_WINDOW = Duration.ofMinutes(10);
    /** The one format both Jellyfin and Emby read, always as UTC. */
    private static final DateTimeFormatter DATE_PLAYED = DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(ZoneOffset.UTC);

    private final ScrobbleService scrobbles;
    private final KeyResolver resolver;
    private final ConnectionService connections;
    private final AddressGuard guard;

    MediaServerConnector(ScrobbleService scrobbles, KeyResolver resolver, ConnectionService connections, AddressGuard guard) {
        this.scrobbles = scrobbles;
        this.resolver = resolver;
        this.connections = connections;
        this.guard = guard;
    }

    SyncReport sync(UUID user, Connection c, JsonNode creds) {
        boolean jellyfin = c.type().equals("JELLYFIN");
        String source = jellyfin ? "jellyfin" : "emby";
        String token = creds.path("token").asString();
        String uid = c.externalUserId();
        if (uid == null) throw new ApiException(HttpStatus.BAD_REQUEST, "EXTERNAL_USER_ID_REQUIRED");
        RestClient http = Http.client(c.baseUrl(), jellyfin
                ? Map.of("Authorization", "MediaBrowser Token=\"" + token + "\"")
                : Map.of("X-Emby-Token", token), guard::check);
        String itemsPath = jellyfin ? "/Items" : "/Users/" + uid + "/Items";

        List<JsonNode> items = new ArrayList<>();
        for (int start = 0; ; start += PAGE) {
            int from = start;
            var page = http.get().uri(b -> b.path(itemsPath).queryParam("userId", uid).queryParam("Recursive", true)
                    .queryParam("IncludeItemTypes", "Movie,Episode").queryParam("Fields", "ProviderIds")
                    .queryParam("EnableUserData", true).queryParam("StartIndex", from).queryParam("Limit", PAGE).build())
                    .retrieve().body(JsonNode.class);
            page.path("Items").forEach(i -> items.add(Http.only(i, "Id", "Type", "Name", "SeriesId", "ProviderIds", "ParentIndexNumber", "IndexNumber",
                    "RunTimeTicks", "MediaSources", "UserData")));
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
                    .retrieve().body(JsonNode.class).path("Items").forEach(s -> series.put(s.path("Id").asString(), Http.only(s, "ProviderIds")));
        }

        Map<String, Push> pushes = connections.pushes(c.id());
        Map<String, ProgressState> progressHere = new HashMap<>();
        if (c.exports()) connections.inProgressEpisodes(user).forEach(p -> progressHere.put(p.canonicalKey(), p));
        Map<String, String> unplayed = new HashMap<>();
        Map<String, Long> runtimes = new HashMap<>();
        Map<String, Double> serverProgress = new HashMap<>();
        // Unwatched in ScroSync after the server's last play: push "unplayed" instead of importing the old play.
        Map<String, OffsetDateTime> unwatchedHere = c.exports() ? scrobbles.manuallyUnwatched(user) : Map.of();
        Map<String, String> toUnplay = new HashMap<>();
        List<Scrobble> plays = new ArrayList<>();
        List<Scrobble> progressPlays = new ArrayList<>();
        int skipped = 0;
        for (var item : items) {
            boolean episode = "Episode".equals(item.path("Type").asString());
            var provider = (episode ? series.getOrDefault(item.path("SeriesId").asString(), item) : item).path("ProviderIds");
            var keyOpt = resolver.resolve(user, new Ids(episode ? "episode" : "movie", Webhooks.integer(Webhooks.ci(provider, "Tmdb")),
                    imdb(Webhooks.str(Webhooks.ci(provider, "Imdb"))), Webhooks.integer(Webhooks.ci(provider, "Tvdb")),
                    Webhooks.integer(item.path("ParentIndexNumber")), Webhooks.integer(item.path("IndexNumber")), false, null))
                    .filter(k -> CanonicalKeys.parse(k) != null);
            if (keyOpt.isEmpty()) {
                skipped++;
                continue;
            }
            String key = keyOpt.get();
            String itemId = item.path("Id").asString();
            String title = Webhooks.str(item.path("Name"));
            long runtimeTicks = runtimeTicks(item);
            if (runtimeTicks > 0) runtimes.put(key, runtimeTicks);
            var userData = item.path("UserData");
            OffsetDateTime last = TrackerBridge.parseTime(Webhooks.str(userData.path("LastPlayedDate")));
            Push push = pushes.get(key);

            if (userData.path("Played").asBoolean(false)) {
                var override = unwatchedHere.get(key);
                if (override != null && (last == null || override.isAfter(last))) {
                    toUnplay.put(key, itemId);
                    continue;
                }
                // A played timestamp created by our own push is an echo, not a new play.
                if (push != null && "WATCHED".equals(push.action())
                        && (last == null || near(last, push.pushedAt()) || near(last, push.watchedAt()))) {
                    continue;
                }
                plays.add(new Scrobble(source, key, Action.WATCHED, 100.0, last,
                        title, last == null ? "unknown" : "exact"));
            } else {
                unplayed.put(key, itemId);
                long positionTicks = userData.path("PlaybackPositionTicks").asLong(0);
                if (episode && positionTicks > 0 && runtimeTicks > 0) {
                    double pct = Math.min(100.0, positionTicks * 100.0 / runtimeTicks);
                    serverProgress.put(key, pct);
                    ProgressState mine = progressHere.get(key);
                    boolean progressEcho = push != null && "PROGRESS".equals(push.action()) && mine != null
                            && Math.abs(mine.progressPct() - pct) < 2.0 && near(push.pushedAt(), OffsetDateTime.now());
                    if (!progressEcho && !scrobbles.completed(user, key)) {
                        progressPlays.add(new Scrobble(source, key, Action.PAUSE, pct, last != null ? last : OffsetDateTime.now(),
                                title, last != null ? "exact" : "unknown"));
                    }
                }
            }
        }
        List<Scrobble> imports = new ArrayList<>(plays);
        imports.addAll(progressPlays);
        int imported = c.imports() && !imports.isEmpty()
                ? (int) scrobbles.apply(user, imports).stream().filter(r -> r.status().equals("RECORDED")).count() : 0;

        int exported = 0;
        if (c.exports()) {
            for (var done : connections.completedKeys(user)) {
                String itemId = unplayed.get(done.canonicalKey());
                if (itemId == null) continue;
                scrobbles.suppressEcho(user, source, done.canonicalKey());
                String played = jellyfin ? "/UserPlayedItems/" + itemId : "/Users/" + uid + "/PlayedItems/" + itemId;
                String userDataPath = jellyfin ? "/UserItems/" + itemId + "/UserData" : "/Users/" + uid + "/Items/" + itemId + "/UserData";
                // The real watch time: without it the server's play looks new after this connection is removed and added again.
                String playedAt = done.lastWatchedAt() == null ? null : DATE_PLAYED.format(done.lastWatchedAt());
                http.post().uri(b -> b.path(played).queryParam("userId", uid)
                        .queryParamIfPresent("DatePlayed", Optional.ofNullable(playedAt)).build()).retrieve().toBodilessEntity();
                http.post().uri(b -> b.path(userDataPath).queryParam("userId", uid).build())
                        .body(Map.of("PlaybackPositionTicks", 0)).retrieve().toBodilessEntity();
                connections.recordPush(c.id(), done.canonicalKey(), "WATCHED", done.lastWatchedAt());
                exported++;
            }
            for (var e : toUnplay.entrySet()) {
                scrobbles.suppressEcho(user, source, e.getKey());
                String played = jellyfin ? "/UserPlayedItems/" + e.getValue() : "/Users/" + uid + "/PlayedItems/" + e.getValue();
                http.delete().uri(b -> b.path(played).queryParam("userId", uid).build()).retrieve().toBodilessEntity();
                connections.recordPush(c.id(), e.getKey(), "UNWATCHED", null);
                exported++;
            }
            // Episode resume points: advance an unplayed server item when ScroSync has newer progress.
            for (var mine : progressHere.values()) {
                String itemId = unplayed.get(mine.canonicalKey());
                Long runtime = runtimes.get(mine.canonicalKey());
                if (itemId == null || runtime == null || runtime <= 0) continue;
                double current = serverProgress.getOrDefault(mine.canonicalKey(), 0.0);
                if (mine.progressPct() <= current + 1.0) continue;
                long ticks = Math.round(runtime * Math.min(100.0, mine.progressPct()) / 100.0);
                if (ticks <= 0) continue;
                scrobbles.suppressEcho(user, source, mine.canonicalKey());
                String userDataPath = jellyfin ? "/UserItems/" + itemId + "/UserData" : "/Users/" + uid + "/Items/" + itemId + "/UserData";
                http.post().uri(b -> b.path(userDataPath).queryParam("userId", uid).build())
                        .body(Map.of("PlaybackPositionTicks", ticks)).retrieve().toBodilessEntity();
                connections.recordPush(c.id(), mine.canonicalKey(), "PROGRESS", mine.lastWatchedAt());
                exported++;
            }
        }
        return new SyncReport(imported, exported, skipped, "OK");
    }

    /** The id if it is one, otherwise null, so the item's other ids or a skip decide instead of a failed import. */
    static String imdb(String raw) {
        return raw != null && raw.matches("tt\\d{1,12}") ? raw : null;
    }

    private static long runtimeTicks(JsonNode item) {
        long ticks = item.path("RunTimeTicks").asLong(0);
        if (ticks > 0) return ticks;
        JsonNode sources = item.path("MediaSources");
        if (sources != null && sources.isArray() && !sources.isEmpty()) {
            return sources.get(0).path("RunTimeTicks").asLong(0);
        }
        return 0;
    }

    private static boolean near(OffsetDateTime a, OffsetDateTime b) {
        return a != null && b != null && Math.abs(Duration.between(a, b).toMinutes()) <= ECHO_WINDOW.toMinutes();
    }
}
