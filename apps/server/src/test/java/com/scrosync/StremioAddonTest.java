package com.scrosync;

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
        seedMetadata(access);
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
        assertThat(manifest.body().get("idPrefixes").toString()).contains("tt").contains("scrosync:");
        assertThat(manifest.body().get("resources").toString()).contains("player").contains("library");
        List<String> ids = new ArrayList<>();
        manifest.body().get("catalogs").forEach(c -> ids.add(c.get("type").asString() + "/" + c.get("id").asString()));
        assertThat(ids).contains("movie/scrosync-continue", "series/scrosync-continue", "series/scrosync-upnext",
                "movie/scrosync-watchlist-movies", "series/scrosync-watchlist-series", "movie/scrosync-list-" + list);
        var preflight = call("OPTIONS", base + "/catalog/movie/scrosync-continue.json", null, null, "Origin", "https://web.stremio.com");
        assertThat(preflight.status()).isEqualTo(204);
        assertThat(preflight.headers().firstValue("Access-Control-Allow-Headers")).contains("*");

        var upNext = metas(base + "/catalog/series/scrosync-upnext.json");
        assertThat(upNext.get(0).get("id").asString()).isEqualTo("tt0944947");
        assertThat(upNext.get(0).get("description").asString()).isEqualTo("Next: S1E2 · The Kingsroad");
        assertThat(metas(base + "/catalog/movie/scrosync-watchlist-movies.json").get(0).get("name").asString()).isEqualTo("The Matrix");
        assertThat(metas(base + "/catalog/movie/scrosync-list-" + list + "/skip=0.json").get(0).get("id").asString()).isEqualTo("tt0133093");
        assertThat(metas(base + "/catalog/movie/scrosync-list-" + list + "/skip=100.json").size()).isZero();

        var meta = call("GET", base + "/meta/series/scrosync:tmdb:1399.json", null, null).body().get("meta");
        assertThat(meta.get("videos").size()).isEqualTo(7);
        assertThat(meta.get("videos").get(1).get("id").asString()).isEqualTo("scrosync:tmdb:1399:1:1");

        assertThat(call("GET", "/stremio/wrong/manifest.json", null, null).status()).isEqualTo(404);
        String jellyfinToken = integrationToken(access, "WEBHOOK_JELLYFIN");
        assertThat(call("GET", "/stremio/" + jellyfinToken + "/manifest.json", null, null).status()).isEqualTo(404);
    }

    @Test
    void playerHookScrobblesAndLibraryHookMirrorsTheWatchlist() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String base = "/stremio/" + integrationToken(access, "STREMIO_ADDON");

        var start = call("GET", base + "/player/movie/tt0133093/action=start&currentTime=600000&duration=8160000.json", null, null).body();
        assertThat(start.get("canonicalKey").asString()).isEqualTo("movie:tmdb:603");
        assertThat(metas(base + "/catalog/movie/scrosync-continue.json").get(0).get("id").asString()).isEqualTo("tt0133093");
        var stop = call("GET", base + "/player/movie/tt0133093/action=stop&currentTime=7000000&duration=8160000.json", null, null).body();
        assertThat(stop.get("status").asString()).isEqualTo("RECORDED");
        assertThat(state(access, "movie:tmdb:603").get("status").asString()).isEqualTo("completed");
        assertThat(metas(base + "/catalog/movie/scrosync-continue.json").size()).isZero();

        var episode = call("GET", base + "/player/series/tt0944947:1:2/action=stop&currentTime=3000000&duration=3240000.json", null, null).body();
        assertThat(episode.get("canonicalKey").asString()).isEqualTo("show:tmdb:1399:s1:e2");

        assertThat(call("GET", base + "/library/series/tt0944947/action=libraryAdd.json", null, null).body().get("canonicalKey").asString())
                .isEqualTo("show:tmdb:1399");
        assertThat(metas(base + "/catalog/series/scrosync-watchlist-series.json").get(0).get("id").asString()).isEqualTo("tt0944947");
        call("GET", base + "/library/series/tt0944947/action=libraryRemove.json", null, null);
        assertThat(metas(base + "/catalog/series/scrosync-watchlist-series.json").size()).isZero();
        assertThat(call("GET", base + "/player/movie/tt0133093/action=rewind.json", null, null).status()).isEqualTo(400);
    }

    @Test
    void libraryEndpointsMatchTheClientViews() throws Exception {
        String access = accessToken();
        seedMetadata(access);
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
        assertThat(metas("/stremio/" + token + "/catalog/series/scrosync-upnext.json").size()).isZero();
        var hook = call("GET", "/stremio/" + token + "/player/movie/tt0133093/action=stop&currentTime=1&duration=1.json", null, null).body();
        assertThat(hook.get("status").asString()).isEqualTo("IGNORED_E2EE");
        assertThat(call("GET", "/api/v1/library/up-next", access, null).status()).isEqualTo(409);
    }

    /** 230 shows and 230 watchlisted films: the same answers as reading title by title, without a query per title. */
    @Test
    void largeLibrariesNeedOnlyAFewQueries() throws Exception {
        String access = accessToken();
        int n = 230;
        String soon = java.time.LocalDate.now().plusDays(3).toString();
        List<Map<String, Object>> states = new ArrayList<>(), items = new ArrayList<>();
        UUID list = UUID.randomUUID();
        var base = Instant.parse("2026-05-01T00:00:00Z");
        for (int i = 1; i <= n; i++) {
            String at = base.plusSeconds(60L * i).toString();
            // Every tenth title has no metadata, every seventh no IMDb id.
            if (i % 10 != 0) {
                cacheMetadata(access, metadata(i, "tv", "Show " + i, i % 7 == 0 ? null : "tt" + (1000 + i), null, "/s.jpg", 40, "2020-01-01", List.of(),
                        List.of(episode(1, 1, "One", "2020-01-01"), episode(1, 2, "Two", "2020-01-08"), episode(1, 3, "Three", i % 23 == 0 ? soon : "2099-01-01")), null));
                cacheMetadata(access, metadata(i, "movie", "Film " + i, i % 7 == 0 ? null : "tt" + (5000 + i), null, "/m.jpg", 90, i % 23 == 0 ? soon : "2020-01-01", List.of(), List.of(), null));
            }
            states.add(completed("show:tmdb:" + i + ":s1:e1", at));
            if (i % 11 == 0) states.add(completed("show:tmdb:" + i + ":s1:e2", at));
            states.add(Map.of("canonicalKey", "movie:tmdb:" + i, "status", "plan_to_watch", "updatedAt", at));
            items.add(Map.of("listId", list, "canonicalKey", (i % 2 == 0 ? "movie" : "show") + ":tmdb:" + i, "rankOrder", i, "updatedAt", at));
        }
        for (int i = 0; i < states.size(); i += 500) push(access, Map.of("deviceId", "d", "mediaStates", states.subList(i, Math.min(states.size(), i + 500))));
        push(access, Map.of("deviceId", "d", "lists", List.of(Map.of("id", list, "name", "Mixed", "exposeInStremio", true, "updatedAt", base.toString())), "listItems", items));

        List<String> upNext = new ArrayList<>(), calendar = new ArrayList<>(), films = new ArrayList<>(), listed = new ArrayList<>();
        for (int i = n; i >= 1; i--) {
            if (i % 10 != 0 && i % 11 != 0) upNext.add("show:tmdb:" + i + " S1E2");
            films.add(i % 10 == 0 ? "scrosync:tmdb:" + i + " movie:tmdb:" + i : (i % 7 == 0 ? "scrosync:tmdb:" + i : "tt" + (5000 + i)) + " Film " + i);
            if (i % 23 == 0 && i % 10 != 0) calendar.addAll(List.of("show:tmdb:" + i + ":s1:e3", "movie:tmdb:" + i));
        }
        for (int i = 1; i <= n; i += 2) listed.add(i % 7 == 0 ? "scrosync:tmdb:" + i : "tt" + (1000 + i));

        String addon = "/stremio/" + integrationToken(access, "STREMIO_ADDON") + "/catalog/";
        assertThat(queries(() -> {
            var body = call("GET", "/api/v1/library/up-next", access, null).body();
            assertThat(body).extracting(u -> u.get("showKey").asString() + " S" + u.get("season") + "E" + u.get("episode")).containsExactlyElementsOf(upNext);
            return body;
        })).isLessThanOrEqualTo(10);
        assertThat(queries(() -> {
            var body = call("GET", "/api/v1/library/calendar", access, null).body();
            assertThat(body).extracting(c -> c.get("key").asString()).containsExactlyInAnyOrderElementsOf(calendar);
            return body;
        })).isLessThanOrEqualTo(10);
        assertThat(queries(() -> {
            for (int skip : List.of(0, 100, 200)) {
                assertThat(metas(addon + "movie/scrosync-watchlist-movies/skip=" + skip + ".json")).extracting(m -> m.get("id").asString() + " " + m.get("name").asString())
                        .containsExactlyElementsOf(films.subList(skip, Math.min(n, skip + 100)));
            }
            return null;
        })).isLessThanOrEqualTo(3 * 6);
        assertThat(queries(() -> {
            assertThat(metas(addon + "series/scrosync-list-" + list + ".json")).extracting(m -> m.get("id").asString()).containsExactlyElementsOf(listed.subList(0, 100));
            assertThat(metas(addon + "series/scrosync-list-" + list + "/skip=100.json")).extracting(m -> m.get("id").asString()).containsExactlyElementsOf(listed.subList(100, listed.size()));
            return null;
        })).isLessThanOrEqualTo(2 * 7);
        assertThat(queries(() -> {
            assertThat(metas(addon + "series/scrosync-upnext/skip=100.json")).extracting(m -> m.get("name").asString() + " " + m.get("description").asString())
                    .startsWith("Show " + upNext.get(100).split("[: ]")[2] + " Next: S1E2 · Two").hasSize(upNext.size() - 100);
            return null;
        })).isLessThanOrEqualTo(12);
    }

    @Test
    void statsFollowTheCallersYearAndBadKeysBreakNoView() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String now = Instant.now().toString();
        // 21:00 on New Year's Eve in New York.
        push(access, Map.of("deviceId", "d", "watchEvents", List.of(Map.of("clientEventId", "n", "canonicalKey", "movie:tmdb:603", "status", "completed",
                "watchedAt", "2026-01-01T02:00:00Z", "updatedAt", now))));
        assertThat(plays(access, "?year=2026")).isEqualTo(1);
        assertThat(plays(access, "?year=2025")).isZero();
        assertThat(plays(access, "?year=2026&tz=America/New_York")).isZero();
        assertThat(plays(access, "?year=2025&tz=America/New_York")).isEqualTo(1);
        assertThat(plays(access, "?year=999999999")).isZero();
        // A diary entry of 1 January has no time and stays in its year.
        push(access, Map.of("deviceId", "d", "watchEvents", List.of(Map.of("clientEventId", "diary", "canonicalKey", "movie:tmdb:603", "status", "completed",
                "timestampPrecision", "day_only", "watchedAt", "2026-01-01T00:00:00Z", "updatedAt", now))));
        assertThat(plays(access, "?year=2026&tz=America/New_York")).isEqualTo(1);
        assertThat(plays(access, "?year=2025&tz=America/New_York")).isEqualTo(1);
        assertThat(call("GET", "/api/v1/library/stats?tz=Mars/Base", access, null).status()).isEqualTo(400);

        for (String bad : List.of("show:tmdb:99999999999:s1:e1", "show:tmdb:5:s99999999999:e1", "movie:tmdb:abc", "movie:tmdb:99999999999")) {
            push(access, Map.of("deviceId", "d", "mediaStates", List.of(completed(bad, now), Map.of("canonicalKey", bad + "0", "status", "plan_to_watch", "updatedAt", now)),
                    "watchEvents", List.of(Map.of("clientEventId", bad, "canonicalKey", bad, "status", "completed", "watchedAt", now, "updatedAt", now))));
        }
        for (String view : List.of("up-next", "calendar", "stats")) {
            assertThat(call("GET", "/api/v1/library/" + view, access, null).status()).as(view).isEqualTo(200);
        }
        assertThat(plays(access, "")).isEqualTo(6);
        String base = "/stremio/" + integrationToken(access, "STREMIO_ADDON");
        assertThat(metas(base + "/catalog/movie/scrosync-watchlist-movies.json").size()).isEqualTo(2);
        assertThat(call("GET", base + "/meta/movie/scrosync:tmdb:99999999999.json", null, null).status()).isEqualTo(404);
    }

    private int plays(String access, String query) throws Exception {
        return call("GET", "/api/v1/library/stats" + query, access, null).body().get("plays").asInt();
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
