package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

class StremioAddonTest extends ApiTest {

    @Test
    void addonServesUpNextCalendarWatchlistAndExposedListsWithOpenCors() throws Exception {
        String access = accessToken();
        String now = Instant.now().toString();
        UUID list = UUID.randomUUID();
        push(access, Map.of("deviceId", "d",
                "mediaStates", List.of(
                        completed("show:tmdb:1399:s1:e1", now),
                        completed("show:tmdb:1400:s1:e1", now),
                        Map.of("canonicalKey", "movie:tmdb:603", "status", "plan_to_watch", "updatedAt", now)),
                "lists", List.of(Map.of("id", list, "name", "Weekend", "exposeInStremio", true, "updatedAt", now)),
                "listItems", List.of(Map.of("listId", list, "canonicalKey", "movie:tmdb:603", "rankOrder", 1, "updatedAt", now))));
        String token = integrationToken(access, "STREMIO_ADDON");
        String base = "/stremio/" + token;

        var manifest = call("GET", base + "/manifest.json", null, null, "Origin", "https://web.stremio.com");
        assertThat(manifest.status()).isEqualTo(200);
        assertThat(manifest.headers().firstValue("Access-Control-Allow-Origin")).contains("*");
        assertThat(manifest.headers().firstValue("Access-Control-Allow-Headers")).contains("*");
        assertThat(manifest.headers().firstValue("Cache-Control").orElse("")).contains("max-age=60").contains("stale-while-revalidate=300");
        assertThat(manifest.body().get("idPrefixes").toString()).contains("tt").contains("streamsync:");
        assertThat(manifest.body().get("resources").toString()).contains("player").contains("library");
        List<String> ids = new ArrayList<>();
        manifest.body().get("catalogs").forEach(c -> ids.add(c.get("type").asString() + "/" + c.get("id").asString()));
        assertThat(ids).contains("movie/streamsync-continue", "series/streamsync-continue", "series/streamsync-upnext",
                "movie/streamsync-watchlist-movies", "series/streamsync-watchlist-series", "movie/streamsync-list-" + list);
        var preflight = call("OPTIONS", base + "/catalog/movie/streamsync-continue.json", null, null, "Origin", "https://web.stremio.com");
        assertThat(preflight.status()).isEqualTo(204);
        assertThat(preflight.headers().firstValue("Access-Control-Allow-Headers")).contains("*");

        var upNext = metas(base + "/catalog/series/streamsync-upnext.json");
        assertThat(upNext.get(0).get("id").asString()).isEqualTo("tt0944947");
        assertThat(upNext.get(0).get("description").asString()).isEqualTo("Next: S1E2 · The Kingsroad");
        assertThat(metas(base + "/catalog/movie/streamsync-watchlist-movies.json").get(0).get("name").asString()).isEqualTo("The Matrix");
        assertThat(metas(base + "/catalog/movie/streamsync-list-" + list + "/skip=0.json").get(0).get("id").asString()).isEqualTo("tt0133093");
        assertThat(metas(base + "/catalog/movie/streamsync-list-" + list + "/skip=100.json").size()).isZero();

        var meta = call("GET", base + "/meta/series/streamsync:tmdb:1399.json", null, null).body().get("meta");
        assertThat(meta.get("videos").size()).isEqualTo(7);
        assertThat(meta.get("videos").get(1).get("id").asString()).isEqualTo("streamsync:tmdb:1399:1:1");

        assertThat(call("GET", "/stremio/wrong/manifest.json", null, null).status()).isEqualTo(404);
        String jellyfinToken = integrationToken(access, "WEBHOOK_JELLYFIN");
        assertThat(call("GET", "/stremio/" + jellyfinToken + "/manifest.json", null, null).status()).isEqualTo(404);
    }

    @Test
    void playerHookScrobblesAndLibraryHookMirrorsTheWatchlist() throws Exception {
        String access = accessToken();
        String base = "/stremio/" + integrationToken(access, "STREMIO_ADDON");

        var start = call("GET", base + "/player/movie/tt0133093/action=start&currentTime=600000&duration=8160000.json", null, null).body();
        assertThat(start.get("canonicalKey").asString()).isEqualTo("movie:tmdb:603");
        assertThat(metas(base + "/catalog/movie/streamsync-continue.json").get(0).get("id").asString()).isEqualTo("tt0133093");
        var stop = call("GET", base + "/player/movie/tt0133093/action=stop&currentTime=7000000&duration=8160000.json", null, null).body();
        assertThat(stop.get("status").asString()).isEqualTo("RECORDED");
        assertThat(state(access, "movie:tmdb:603").get("status").asString()).isEqualTo("completed");
        assertThat(metas(base + "/catalog/movie/streamsync-continue.json").size()).isZero();

        var episode = call("GET", base + "/player/series/tt0944947:1:2/action=stop&currentTime=3000000&duration=3240000.json", null, null).body();
        assertThat(episode.get("canonicalKey").asString()).isEqualTo("show:tmdb:1399:s1:e2");

        assertThat(call("GET", base + "/library/series/tt0944947/action=libraryAdd.json", null, null).body().get("canonicalKey").asString())
                .isEqualTo("show:tmdb:1399");
        assertThat(metas(base + "/catalog/series/streamsync-watchlist-series.json").get(0).get("id").asString()).isEqualTo("tt0944947");
        call("GET", base + "/library/series/tt0944947/action=libraryRemove.json", null, null);
        assertThat(metas(base + "/catalog/series/streamsync-watchlist-series.json").size()).isZero();
        assertThat(call("GET", base + "/player/movie/tt0133093/action=rewind.json", null, null).status()).isEqualTo(400);
    }

    @Test
    void libraryEndpointsMatchTheClientViews() throws Exception {
        String access = accessToken();
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(completed("show:tmdb:1399:s1:e1", now), completed("show:tmdb:1400:s1:e1", now))));
        String token = integrationToken(access, "SCROBBLE_API");
        call("POST", "/api/v1/scrobble/stop", token, Map.of("canonicalKey", "movie:tmdb:603", "progress", 100));

        var upNext = call("GET", "/api/v1/library/up-next?tz=Asia/Kolkata", access, null).body();
        assertThat(upNext).anySatisfy(u -> assertThat(u.get("showKey").asString() + " S" + u.get("season").asInt() + "E" + u.get("episode").asInt())
                .isEqualTo("show:tmdb:1399 S1E2"));
        var calendar = call("GET", "/api/v1/library/calendar", access, null).body();
        assertThat(calendar.size()).isEqualTo(1);
        assertThat(calendar.get(0).get("key").asString()).isEqualTo("show:tmdb:1400:s1:e2");
        call("GET", "/api/v1/metadata/movie/603", access, null); // runtime comes from the metadata cache
        var stats = call("GET", "/api/v1/library/stats", access, null).body();
        assertThat(stats.get("plays").asInt()).isEqualTo(1);
        assertThat(stats.get("minutes").asInt()).isEqualTo(136);
    }

    @Test
    void strictE2eeTurnsTheAddonOff() throws Exception {
        String access = accessToken();
        String token = integrationToken(access, "STREMIO_ADDON");
        call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "E2EE", "e2eeSalt", Base64.getEncoder().encodeToString(new byte[16])));
        assertThat(call("GET", "/stremio/" + token + "/manifest.json", null, null).body().get("catalogs").size()).isZero();
        assertThat(metas("/stremio/" + token + "/catalog/series/streamsync-upnext.json").size()).isZero();
        var hook = call("GET", "/stremio/" + token + "/player/movie/tt0133093/action=stop&currentTime=1&duration=1.json", null, null).body();
        assertThat(hook.get("status").asString()).isEqualTo("IGNORED_E2EE");
        assertThat(call("GET", "/api/v1/library/up-next", access, null).status()).isEqualTo(409);
    }

    private JsonNode metas(String path) throws Exception {
        var r = call("GET", path, null, null);
        assertThat(r.status()).as(path).isEqualTo(200);
        return r.body().get("metas");
    }

    private static Map<String, Object> completed(String key, String at) {
        return Map.of("canonicalKey", key, "status", "completed", "playCount", 1, "lastWatchedAt", at, "updatedAt", at);
    }
}
