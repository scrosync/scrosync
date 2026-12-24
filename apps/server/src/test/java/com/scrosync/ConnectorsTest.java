package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import com.scrosync.stremio.WatchedBitField;
import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Action;
import com.scrosync.sync.ScrobbleService.Scrobble;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class ConnectorsTest extends ApiTest {

    @Autowired
    ScrobbleService scrobbles;

    @Test
    void jellyfinPullsPlaysPushesWatchedAndSuppressesTheEcho() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String now = Instant.now().toString();
        // Watched in ScroSync, unplayed on Jellyfin: must be pushed.
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "show:tmdb:1399:s1:e2", "status", "completed",
                "playCount", 1, "lastWatchedAt", now, "updatedAt", now))));
        UpstreamStub.ROUTES.put("GET /jf/Items", (q, b) -> q.contains("Ids=s1")
                ? """
                  {"Items":[{"Id":"s1","Type":"Series","ProviderIds":{"Tmdb":"1399","Imdb":"tt0944947"}}],"TotalRecordCount":1}"""
                : """
                  {"Items":[
                    {"Id":"m1","Type":"Movie","Name":"The Matrix","ProviderIds":{"Tmdb":"603"},"UserData":{"Played":true,"LastPlayedDate":"2026-11-01T20:00:00.0000000Z"}},
                    {"Id":"ep1","Type":"Episode","SeriesId":"s1","ParentIndexNumber":1,"IndexNumber":1,"ProviderIds":{"Tvdb":"3254640"},"UserData":{"Played":true,"LastPlayedDate":"2026-11-02T20:00:00Z"}},
                    {"Id":"ep2","Type":"Episode","SeriesId":"s1","ParentIndexNumber":1,"IndexNumber":2,"ProviderIds":{},"UserData":{"Played":false}}
                  ],"TotalRecordCount":3}""");
        UpstreamStub.route("POST /jf/UserPlayedItems/ep2", "{}");
        UpstreamStub.route("POST /jf/UserItems/ep2/UserData", "{}");

        var conn = call("POST", "/api/v1/integrations/servers", access, Map.of("type", "JELLYFIN", "baseUrl", UpstreamStub.baseUrl() + "/jf",
                "token", "jf-secret-token", "externalUserId", "u1", "syncDirection", "TWO_WAY"));
        assertThat(conn.status()).as(String.valueOf(conn.body())).isEqualTo(201);
        String id = conn.body().get("id").asString();
        byte[] stored = db.sql("SELECT encrypted_credentials FROM external_connections WHERE id = CAST(:id AS uuid)").param("id", id).query(byte[].class).single();
        assertThat(new String(stored, java.nio.charset.StandardCharsets.ISO_8859_1)).doesNotContain("jf-secret-token");

        var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(report.body().get("imported").asInt()).isEqualTo(2);
        assertThat(report.body().get("exported").asInt()).isEqualTo(1);
        assertThat(UpstreamStub.sent("POST", "/jf/UserPlayedItems/ep2")).hasSize(1);
        assertThat(UpstreamStub.sent("POST", "/jf/UserItems/ep2/UserData").getFirst().body()).contains("\"PlaybackPositionTicks\":0");
        assertThat(state(access, "movie:tmdb:603").get("lastWatchedAt").asString()).startsWith("2026-11-01T20:00");
        assertThat(state(access, "show:tmdb:1399:s1:e1").get("status").asString()).isEqualTo("completed");

        // Jellyfin's own webhook for the item ScroSync just marked: ignored, so no second play.
        String hook = integrationToken(access, "WEBHOOK_JELLYFIN");
        var echo = call("POST", "/api/v1/integrations/webhook/jellyfin/" + hook, null, Map.of("NotificationType", "PlaybackStop",
                "ItemType", "Episode", "SeriesName", "Game of Thrones", "Provider_tvdb", "3254641", "SeasonNumber", 1, "EpisodeNumber", 2, "PlayedToCompletion", true));
        assertThat(echo.body().get("status").asString()).isEqualTo("IGNORED_ECHO");

        // A second sync is idempotent.
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("imported").asInt()).isZero();

        // Unwatched in ScroSync after Jellyfin's last play: Jellyfin gets unmarked and the old play is not re-imported.
        unwatch(access, "movie:tmdb:603");
        UpstreamStub.route("DELETE /jf/UserPlayedItems/m1", "{}");
        call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(UpstreamStub.sent("DELETE", "/jf/UserPlayedItems/m1")).hasSize(1);
        assertThat(state(access, "movie:tmdb:603").get("status").isNull()).isTrue();
    }

    @Test
    void plexPinSignInThenPullAndScrobbleBack() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "show:tmdb:1399:s1:e1", "status", "completed",
                "playCount", 1, "lastWatchedAt", now, "updatedAt", now))));
        UpstreamStub.route("POST /plextv/api/v2/pins", "{\"id\":77,\"code\":\"ABCD\"}");
        UpstreamStub.route("GET /plextv/api/v2/pins/77", "{\"id\":77,\"authToken\":\"plex-token\"}");
        UpstreamStub.route("GET /plex/library/sections", "{\"MediaContainer\":{\"Directory\":[{\"key\":\"1\",\"type\":\"movie\"},{\"key\":\"2\",\"type\":\"show\"}]}}");
        UpstreamStub.route("GET /plex/library/sections/1/all", """
                {"MediaContainer":{"Metadata":[{"ratingKey":"10","title":"The Matrix","Guid":[{"id":"tmdb://603"}],"viewCount":2,"lastViewedAt":1764000000}]}}""");
        UpstreamStub.ROUTES.put("GET /plex/library/sections/2/all", (q, b) -> q.contains("type=2")
                ? "{\"MediaContainer\":{\"Metadata\":[{\"ratingKey\":\"20\",\"Guid\":[{\"id\":\"tvdb://121361\"}]}]}}"
                : "{\"MediaContainer\":{\"Metadata\":[{\"ratingKey\":\"21\",\"grandparentRatingKey\":\"20\",\"parentIndex\":1,\"index\":1}]}}");
        UpstreamStub.route("GET /plex/:/scrobble", "{}");

        var pin = call("POST", "/api/v1/integrations/plex/pin", access, null).body();
        assertThat(pin.get("authUrl").asString()).contains("code=ABCD").contains("clientID=scrosync-");
        var conn = call("POST", "/api/v1/integrations/plex/pin/77", access, Map.of("baseUrl", UpstreamStub.baseUrl() + "/plex", "syncDirection", "TWO_WAY"));
        assertThat(conn.status()).isEqualTo(201);

        var report = call("POST", "/api/v1/integrations/servers/" + conn.body().get("id").asString() + "/sync", access, null).body();
        assertThat(report.get("imported").asInt()).isEqualTo(1);
        assertThat(report.get("exported").asInt()).isEqualTo(1);
        assertThat(UpstreamStub.sent("GET", "/plex/:/scrobble").getLast().query()).contains("key=21");
        assertThat(state(access, "movie:tmdb:603").get("status").asString()).isEqualTo("completed");
    }

    @Test
    void stremioLinkThenImportFillsGapsAndPushesWatchedBits() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String now = Instant.now().toString();
        String ttg = "tt0944947";
        var videos = List.of(ttg + ":1:1", ttg + ":1:2", ttg + ":1:3");
        String watched = WatchedBitField.empty(videos).with(ttg + ":1:1").encode();
        // 603 already has an exact play: the Stremio import must not add a second one. S1E3 is watched only in ScroSync.
        push(access, Map.of("deviceId", "d",
                "watchEvents", List.of(Map.of("clientEventId", "exact-603", "canonicalKey", "movie:tmdb:603", "watchedAt", "2026-10-01T20:00:00Z",
                        "status", "completed", "mediaType", "movie", "updatedAt", now)),
                "mediaStates", List.of(
                        Map.of("canonicalKey", "movie:tmdb:603", "status", "completed", "playCount", 1, "lastWatchedAt", "2026-10-01T20:00:00Z", "updatedAt", now),
                        Map.of("canonicalKey", "show:tmdb:1399:s1:e3", "status", "completed", "playCount", 1, "lastWatchedAt", now, "updatedAt", now))));
        UpstreamStub.route("GET /stremio-link/api/v2/create", "{\"result\":{\"code\":\"XYZW\",\"link\":\"https://link.stremio.com/?code=XYZW\"}}");
        UpstreamStub.route("GET /stremio-link/api/v2/read", "{\"result\":{\"authKey\":\"stremio-auth\"}}");
        UpstreamStub.route("POST /stremio-api/api/datastoreGet", """
                {"result":[
                  {"_id":"tt0133093","type":"movie","name":"The Matrix","state":{"timesWatched":1,"lastWatched":"2026-11-05T10:00:00.000Z"}},
                  {"_id":"%s","type":"series","name":"Game of Thrones","state":{"watched":"%s","lastWatched":"2026-11-06T10:00:00.000Z",
                   "video_id":"tt0944947:1:2","timeOffset":600000,"duration":3600000}}
                ]}""".formatted(ttg, watched));
        UpstreamStub.route("GET /cinemeta/meta/series/" + ttg + ".json", """
                {"meta":{"videos":[{"id":"%1$s:1:1","season":1,"episode":1},{"id":"%1$s:1:2","season":1,"episode":2},{"id":"%1$s:1:3","season":1,"episode":3}]}}"""
                .formatted(ttg));
        UpstreamStub.route("POST /stremio-api/api/datastorePut", "{\"result\":{\"success\":true}}");

        assertThat(call("POST", "/api/v1/integrations/stremio/link", access, null).body().get("code").asString()).isEqualTo("XYZW");
        var conn = call("POST", "/api/v1/integrations/stremio/link/XYZW?syncDirection=TWO_WAY", access, null);
        assertThat(conn.status()).isEqualTo(201);

        var report = call("POST", "/api/v1/integrations/servers/" + conn.body().get("id").asString() + "/sync", access, null).body();
        assertThat(report.get("imported").asInt()).isEqualTo(2);
        var resume = state(access, "show:tmdb:1399:s1:e2");
        assertThat(resume.get("status").asString()).isEqualTo("in_progress");
        assertThat(resume.get("maxProgressPct").asDouble()).isBetween(16.0, 17.0);
        var movie = state(access, "movie:tmdb:603");
        assertThat(movie.get("playCount").asInt()).isEqualTo(1);
        assertThat(movie.get("lastWatchedAt").asString()).startsWith("2026-10-01T20:00");
        assertThat(state(access, "show:tmdb:1399:s1:e1").get("status").asString()).isEqualTo("completed");

        String put = UpstreamStub.sent("POST", "/stremio-api/api/datastorePut").getLast().body();
        var pushed = json.readTree(put).get("changes").get(0).get("state").get("watched").asString();
        assertThat(WatchedBitField.decode(pushed, videos).orElseThrow().bits()).containsExactly(true, false, true);
    }

    @Test
    void jellyfinTwoWayEpisodeSyncUsesLatestTimestampPushesProgressAndIgnoresEchoes() throws Exception {
        String access = accessToken();
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(
                Map.of("canonicalKey", "show:tmdb:1399:s1:e1", "status", "completed", "playCount", 1,
                        "lastWatchedAt", "2026-11-02T20:00:00Z", "updatedAt", now),
                Map.of("canonicalKey", "show:tmdb:1399:s1:e2", "status", "in_progress", "playCount", 0,
                        "maxProgressPct", 40.0, "lastWatchedAt", now, "updatedAt", now),
                Map.of("canonicalKey", "show:tmdb:1399:s1:e4", "status", "completed", "playCount", 1,
                        "lastWatchedAt", "2026-10-01T20:00:00Z", "updatedAt", now))));
        String[] ep1Played = {"2026-11-01T20:00:00Z"};
        String[] ep4Played = {null};
        UpstreamStub.ROUTES.put("GET /jf2/Items", (q, body) -> {
            if (q.contains("Ids=s1")) return "{\"Items\":[{\"Id\":\"s1\",\"Type\":\"Series\",\"ProviderIds\":{\"Tmdb\":\"1399\"}}],\"TotalRecordCount\":1}";
            String ep1 = ep1Played[0] == null ? "\"Played\":false" : "\"Played\":true,\"LastPlayedDate\":\"" + ep1Played[0] + "\"";
            String ep4 = ep4Played[0] == null
                    ? "\"Played\":false"
                    : "\"Played\":true,\"LastPlayedDate\":\"" + ep4Played[0] + "\"";
            return """
                    {"Items":[
                      {"Id":"ep1","Type":"Episode","SeriesId":"s1","ParentIndexNumber":1,"IndexNumber":1,"RunTimeTicks":10000000,"ProviderIds":{},"UserData":{%s}},
                      {"Id":"ep2","Type":"Episode","SeriesId":"s1","ParentIndexNumber":1,"IndexNumber":2,"RunTimeTicks":10000000,"ProviderIds":{},"UserData":{"Played":false,"PlaybackPositionTicks":0}},
                      {"Id":"ep3","Type":"Episode","SeriesId":"s1","ParentIndexNumber":1,"IndexNumber":3,"RunTimeTicks":10000000,"ProviderIds":{},"UserData":{"Played":false,"PlaybackPositionTicks":5000000}},
                      {"Id":"ep4","Type":"Episode","SeriesId":"s1","ParentIndexNumber":1,"IndexNumber":4,"RunTimeTicks":10000000,"ProviderIds":{},"UserData":{%s}}
                    ],"TotalRecordCount":4}""".formatted(ep1, ep4);
        });
        UpstreamStub.route("POST /jf2/UserPlayedItems/ep4", "{}");
        UpstreamStub.route("POST /jf2/UserItems/ep4/UserData", "{}");
        UpstreamStub.route("POST /jf2/UserItems/ep2/UserData", "{}");
        var conn = call("POST", "/api/v1/integrations/servers", access, Map.of("type", "JELLYFIN", "baseUrl", UpstreamStub.baseUrl() + "/jf2",
                "token", "jf2-token", "externalUserId", "u1", "syncDirection", "TWO_WAY"));
        assertThat(conn.status()).as(String.valueOf(conn.body())).isEqualTo(201);
        String id = conn.body().get("id").asString();

        // First sync: older Jellyfin episode play is ignored (latest stays 2026-11-02), episode 3 progress imports,
        // episode 2 progress pushes, and episode 4 completed state pushes.
        var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(state(access, "show:tmdb:1399:s1:e1").get("lastWatchedAt").asString()).startsWith("2026-11-02T20:00");
        var ep3 = state(access, "show:tmdb:1399:s1:e3");
        assertThat(ep3.get("status").asString()).isEqualTo("in_progress");
        assertThat(ep3.get("maxProgressPct").asDouble()).isBetween(49.0, 51.0);
        assertThat(UpstreamStub.sent("POST", "/jf2/UserItems/ep2/UserData").getLast().body()).contains("\"PlaybackPositionTicks\":4000000");
        assertThat(UpstreamStub.sent("POST", "/jf2/UserPlayedItems/ep4")).hasSize(1);

        // Jellyfin now reports a newer episode 1 play: latest wins. Episode 4's pushed echo is not re-imported.
        ep1Played[0] = "2026-11-03T20:00:00Z";
        ep4Played[0] = Instant.now().toString();
        call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(state(access, "show:tmdb:1399:s1:e1").get("lastWatchedAt").asString()).startsWith("2026-11-03T20:00");
        assertThat(state(access, "show:tmdb:1399:s1:e4").get("lastWatchedAt").asString()).startsWith("2026-10-01T20:00");
    }

    @Test
    void plexTwoWayEpisodeProgressPushesAndPulls() throws Exception {
        String access = accessToken();
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(
                Map.of("canonicalKey", "show:tmdb:1399:s1:e2", "status", "in_progress", "playCount", 0,
                        "maxProgressPct", 60.0, "lastWatchedAt", now, "updatedAt", now))));
        UpstreamStub.route("GET /plex2/library/sections", "{\"MediaContainer\":{\"Directory\":[{\"key\":\"2\",\"type\":\"show\"}]}}");
        UpstreamStub.ROUTES.put("GET /plex2/library/sections/2/all", (q, body) -> q.contains("type=2")
                ? "{\"MediaContainer\":{\"Metadata\":[{\"ratingKey\":\"20\",\"Guid\":[{\"id\":\"tmdb://1399\"}]}]}}"
                : "{\"MediaContainer\":{\"Metadata\":["
                  + "{\"ratingKey\":\"22\",\"grandparentRatingKey\":\"20\",\"parentIndex\":1,\"index\":2,\"viewCount\":0,\"viewOffset\":0,\"duration\":1000000},"
                  + "{\"ratingKey\":\"23\",\"grandparentRatingKey\":\"20\",\"parentIndex\":1,\"index\":3,\"viewCount\":0,\"viewOffset\":500000,\"duration\":1000000}"
                  + "]}}");
        UpstreamStub.route("GET /plex2/:/progress", "{}");
        UpstreamStub.route("GET /plex2/:/scrobble", "{}");
        String connId = call("POST", "/api/v1/integrations/servers", access, Map.of("type", "PLEX", "baseUrl", UpstreamStub.baseUrl() + "/plex2",
                "token", "plex-token", "syncDirection", "TWO_WAY")).body().get("id").asString();
        var report = call("POST", "/api/v1/integrations/servers/" + connId + "/sync", access, null);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(UpstreamStub.sent("GET", "/plex2/:/progress").getLast().query()).contains("key=22").contains("time=600000");
        var ep3 = state(access, "show:tmdb:1399:s1:e3");
        assertThat(ep3.get("status").asString()).isEqualTo("in_progress");
        assertThat(ep3.get("maxProgressPct").asDouble()).isBetween(49.0, 51.0);
    }

    @Test
    void stremioUnwatchClearsMovieAndEpisodeBits() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String ttg = "tt0944947";
        var videos = List.of(ttg + ":1:1", ttg + ":1:2");
        String watched = WatchedBitField.empty(videos).with(ttg + ":1:1").encode();
        var before = OffsetDateTime.parse("2026-11-05T10:00:00Z");
        scrobbles.apply(userId(access), List.of(new Scrobble("kodi", "movie:tmdb:603", Action.WATCHED, 100.0, before, "The Matrix", "exact"),
                new Scrobble("kodi", "show:tmdb:1399:s1:e1", Action.WATCHED, 100.0, before, "Winter Is Coming", "exact")));
        unwatch(access, "movie:tmdb:603", "show:tmdb:1399:s1:e1");
        UpstreamStub.route("GET /stremio-link/api/v2/create", "{\"result\":{\"code\":\"U1\",\"link\":\"https://link.stremio.com/?code=U1\"}}");
        UpstreamStub.route("GET /stremio-link/api/v2/read", "{\"result\":{\"authKey\":\"stremio-unwatch\"}}");
        UpstreamStub.route("POST /stremio-api/api/datastoreGet", """
                {"result":[
                  {"_id":"tt0133093","type":"movie","name":"The Matrix","state":{"timesWatched":1,"flaggedWatched":1,"lastWatched":"2026-11-05T10:00:00.000Z"}},
                  {"_id":"%s","type":"series","name":"Game of Thrones","state":{"watched":"%s","lastWatched":"2026-11-06T10:00:00.000Z"}}
                ]}""".formatted(ttg, watched));
        UpstreamStub.route("GET /cinemeta/meta/series/" + ttg + ".json",
                "{\"meta\":{\"videos\":[{\"id\":\"%s:1:1\",\"season\":1,\"episode\":1},{\"id\":\"%s:1:2\",\"season\":1,\"episode\":2}]}}".formatted(ttg, ttg));
        UpstreamStub.route("POST /stremio-api/api/datastorePut", "{\"result\":{\"success\":true}}");

        assertThat(call("POST", "/api/v1/integrations/stremio/link", access, null).status()).isEqualTo(200);
        var conn = call("POST", "/api/v1/integrations/stremio/link/U1?syncDirection=TWO_WAY", access, null);
        assertThat(conn.status()).isEqualTo(201);
        var report = call("POST", "/api/v1/integrations/servers/" + conn.body().get("id").asString() + "/sync", access, null);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(report.body().get("imported").asInt()).isZero();
        var changes = json.readTree(UpstreamStub.sent("POST", "/stremio-api/api/datastorePut").getLast().body()).get("changes");
        var movie = findChange(changes, "tt0133093");
        assertThat(movie.get("state").get("timesWatched").asInt()).isZero();
        assertThat(movie.get("state").get("flaggedWatched").asInt()).isZero();
        var series = findChange(changes, ttg);
        assertThat(WatchedBitField.decode(series.get("state").get("watched").asString(), videos).orElseThrow().bits())
                .containsExactly(false, false);
    }

    @Test
    void mediaServersGetTheRealWatchTimeSoReconnectingAddsNoPlay() throws Exception {
        for (String type : List.of("JELLYFIN", "EMBY")) {
            String access = accessToken();
            boolean jellyfin = type.equals("JELLYFIN");
            String base = "/dates-" + type, items = base + (jellyfin ? "/Items" : "/Users/u1/Items");
            String played = base + (jellyfin ? "/UserPlayedItems/m1" : "/Users/u1/PlayedItems/m1");
            push(access, Map.of("deviceId", "d",
                    "watchEvents", List.of(Map.of("clientEventId", "e1", "canonicalKey", "movie:tmdb:603", "watchedAt", "2026-10-01T20:00:30Z",
                            "status", "completed", "mediaType", "movie", "updatedAt", "2026-10-01T20:00:30Z")),
                    "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed", "playCount", 1,
                            "lastWatchedAt", "2026-10-01T20:00:30Z", "updatedAt", "2026-10-01T20:00:30Z"))));
            // Like the real servers: the item is played at the given time, or now when none was sent. The odd id is not importable.
            UpstreamStub.ROUTES.put("GET " + items, (q, b) -> {
                var sent = UpstreamStub.sent("POST", played);
                String at = sent.isEmpty() ? null : sent.getLast().query().replaceAll(".*DatePlayed=(\\d{4})(\\d\\d)(\\d\\d)(\\d\\d)(\\d\\d)(\\d\\d).*", "$1-$2-$3T$4:$5:$6Z");
                if (at != null && at.length() != 20) at = Instant.now().toString();
                return """
                        {"Items":[
                          {"Id":"bad","Type":"Movie","Name":"Odd","ProviderIds":{"Imdb":"https://www.imdb.com/title/tt0000001/"},"UserData":{"Played":true,"LastPlayedDate":"not a date"}},
                          {"Id":"m1","Type":"Movie","Name":"The Matrix","ProviderIds":{"Tmdb":"603"},"UserData":{%s}}],"TotalRecordCount":2}"""
                        .formatted(at == null ? "\"Played\":false" : "\"Played\":true,\"LastPlayedDate\":\"" + at + "\"");
            });
            UpstreamStub.route("POST " + played, "{}");
            UpstreamStub.route("POST " + base + (jellyfin ? "/UserItems/m1/UserData" : "/Users/u1/Items/m1/UserData"), "{}");
            var server = Map.of("type", type, "baseUrl", UpstreamStub.baseUrl() + base, "token", "key", "externalUserId", "u1", "syncDirection", "TWO_WAY");
            for (int round = 0; round < 2; round++) {
                String id = call("POST", "/api/v1/integrations/servers", access, server).body().get("id").asString();
                var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
                assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
                assertThat(report.body().get("skipped").asInt()).isEqualTo(1);
                call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
                assertThat(call("DELETE", "/api/v1/integrations/servers/" + id, access, null).status()).isEqualTo(204);
            }
            assertThat(UpstreamStub.sent("POST", played)).hasSize(1);
            assertThat(UpstreamStub.sent("POST", played).getFirst().query()).contains("DatePlayed=20261001200030");
            assertThat(state(access, "movie:tmdb:603").get("playCount").asInt()).isEqualTo(1);
        }
    }

    /** Plex dates a title ScroSync marks at the time of the mark, so only the record of that mark tells it from a play. */
    @Test
    void plexNeverTurnsAMarkFromScroSyncIntoAPlay() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        scrobbles.apply(user, List.of(new Scrobble("kodi", "movie:tmdb:603", Action.WATCHED, 100.0, OffsetDateTime.now().minusDays(30), "The Matrix", "exact")));
        var marked = new AtomicReference<>("");
        UpstreamStub.route("GET /plex4/library/sections", "{\"MediaContainer\":{\"Directory\":[{\"key\":\"1\",\"type\":\"movie\"}]}}");
        UpstreamStub.ROUTES.put("GET /plex4/library/sections/1/all", (q, b) -> """
                {"MediaContainer":{"totalSize":1,"Metadata":[{"ratingKey":"9","title":"The Matrix",%s"Guid":[{"id":"tmdb://603"}]}]}}""".formatted(marked.get()));
        // Plex marks the title, but its answer is lost on the way.
        UpstreamStub.ROUTES.put("GET /plex4/:/scrobble", (q, b) -> {
            marked.set("\"viewCount\":1,\"lastViewedAt\":" + Instant.now().getEpochSecond() + ",");
            return "!504";
        });
        var server = Map.of("type", "PLEX", "baseUrl", UpstreamStub.baseUrl() + "/plex4/", "token", "old", "syncDirection", "TWO_WAY");
        String id = call("POST", "/api/v1/integrations/servers", access, server).body().get("id").asString();
        call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        db.sql("DELETE FROM echo_suppressions WHERE user_id = :user").param("user", user).update();
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("imported").asInt()).isZero();

        // A new sign-in to the same server keeps that record.
        var again = new HashMap<String, Object>(server);
        again.put("token", "new");
        assertThat(call("POST", "/api/v1/integrations/servers", access, again).body().get("id").asString()).isEqualTo(id);
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("imported").asInt()).isZero();
        assertThat(UpstreamStub.sent("GET", "/plex4/library/sections").getLast().headers().getFirst("X-Plex-Token")).isEqualTo("new");
        assertThat(state(access, "movie:tmdb:603").get("playCount").asInt()).isEqualTo(1);
    }

    @Test
    void plexSignInsAreSeparatePerUserAndBigSectionsAreReadInPages() throws Exception {
        String alice = accessToken(), mallory = accessToken();
        UpstreamStub.route("POST /plextv/api/v2/pins", "{\"id\":78,\"code\":\"WXYZ\"}");
        UpstreamStub.route("GET /plextv/api/v2/pins/78", "{\"id\":78,\"authToken\":\"plex-token\"}");
        String url = call("POST", "/api/v1/integrations/plex/pin", alice, null).body().get("authUrl").asString();
        String client = url.replaceAll(".*clientID=([^&]+)&.*", "$1");
        assertThat(client).startsWith("scrosync-");
        assertThat(UpstreamStub.sent("POST", "/plextv/api/v2/pins").getLast().headers().getFirst("X-Plex-Client-Identifier")).isEqualTo(client);
        assertThat(call("POST", "/api/v1/integrations/plex/pin", mallory, null).body().get("authUrl").asString()).doesNotContain(client);
        call("POST", "/api/v1/integrations/plex/pin/78", mallory, Map.of("baseUrl", UpstreamStub.baseUrl() + "/plex3"));
        assertThat(UpstreamStub.sent("GET", "/plextv/api/v2/pins/78").getLast().headers().getFirst("X-Plex-Client-Identifier")).isNotEqualTo(client);

        String id = call("POST", "/api/v1/integrations/plex/pin/78", alice, Map.of("baseUrl", UpstreamStub.baseUrl() + "/plex3")).body().get("id").asString();
        assertThat(UpstreamStub.sent("GET", "/plextv/api/v2/pins/78").getLast().headers().getFirst("X-Plex-Client-Identifier")).isEqualTo(client);
        UpstreamStub.route("GET /plex3/library/sections", "{\"MediaContainer\":{\"Directory\":[{\"key\":\"1\",\"type\":\"movie\"}]}}");
        UpstreamStub.ROUTES.put("GET /plex3/library/sections/1/all", (q, b) -> {
            int start = q.contains("X-Plex-Container-Start=0") ? 0 : 2;
            return """
                    {"MediaContainer":{"totalSize":4,"Metadata":[
                      {"ratingKey":"%1$d","title":"A","Guid":[{"id":"tmdb://%2$d"}],"viewCount":1,"lastViewedAt":1764000000},
                      {"ratingKey":"%1$d1","title":"B","Guid":[{"id":"imdb://not:an:id"}],"viewCount":1,"lastViewedAt":1764000000}]}}"""
                    .formatted(start, 80_000 + start);
        });
        var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", alice, null);
        assertThat(report.body().get("imported").asInt()).as(String.valueOf(report.body())).isEqualTo(2);
        assertThat(report.body().get("skipped").asInt()).isEqualTo(2);
    }

    @Test
    void oneSeriesWithoutCinemetaDetailsStopsNothingAndUnchangedItemsAreNotWritten() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        var ep = new java.util.LinkedHashMap<>(episode(1, 2, "The Kingsroad", "2011-04-24"));
        ep.put("runtime", 30);
        cacheMetadata(access, metadata(1399, "tv", "Game of Thrones", "tt0944947", 121361, "/got.jpg", 60, "2011-04-17", List.of(), List.of(ep), null));
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "show:tmdb:1399:s1:e2", "status", "in_progress",
                "playCount", 0, "maxProgressPct", 50.0, "lastWatchedAt", now, "updatedAt", now))));
        String[] series = {"{\"watched\":\"\",\"lastWatched\":\"2026-11-06T10:00:00.000Z\"}"};
        UpstreamStub.route("GET /stremio-link/api/v2/read", "{\"result\":{\"authKey\":\"cinemeta-down\"}}");
        UpstreamStub.ROUTES.put("POST /stremio-api/api/datastoreGet", (q, b) -> """
                {"result":[
                  {"_id":"tt1400000","type":"series","name":"Soon Show","state":{"watched":""}},
                  {"_id":"tt0944947","type":"series","name":"Game of Thrones","state":%s},
                  {"_id":"tt0133093","type":"movie","name":"The Matrix","state":{"timesWatched":1,"lastWatched":"2026-11-05T10:00:00.000Z"}}
                ]}""".formatted(series[0]));
        UpstreamStub.route("GET /cinemeta/meta/series/tt1400000.json", "!500");
        UpstreamStub.route("GET /cinemeta/meta/series/tt0944947.json",
                "{\"meta\":{\"videos\":[{\"id\":\"tt0944947:1:1\",\"season\":1,\"episode\":1},{\"id\":\"tt0944947:1:2\",\"season\":1,\"episode\":2}]}}");
        UpstreamStub.route("POST /stremio-api/api/datastorePut", "{\"result\":{\"success\":true}}");
        String id = call("POST", "/api/v1/integrations/stremio/link/C1", access, null).body().get("id").asString();
        int before = UpstreamStub.sent("POST", "/stremio-api/api/datastorePut").size();
        var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(report.body().get("imported").asInt()).isEqualTo(1);
        assertThat(report.body().get("skipped").asInt()).isEqualTo(1);
        assertThat(state(access, "movie:tmdb:603").get("status").asString()).isEqualTo("completed");
        assertThat(UpstreamStub.sent("POST", "/stremio-api/api/datastorePut")).hasSize(before + 1);

        // Stremio now holds the position, with its time cut to whole seconds.
        series[0] = "{\"watched\":\"\",\"video_id\":\"tt0944947:1:2\",\"timeOffset\":900000,\"duration\":1800000,\"lastWatched\":\""
                + Instant.parse(now).truncatedTo(java.time.temporal.ChronoUnit.SECONDS) + "\"}";
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("exported").asInt()).isZero();
        assertThat(UpstreamStub.sent("POST", "/stremio-api/api/datastorePut")).hasSize(before + 1);

        // An ended Stremio session is an error, not an empty library.
        UpstreamStub.route("POST /stremio-api/api/datastoreGet", "{\"error\":{\"message\":\"Session does not exist\",\"code\":1}}");
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).status()).isEqualTo(502);
    }

    private static tools.jackson.databind.JsonNode findChange(tools.jackson.databind.JsonNode changes, String id) {
        for (var change : changes) if (id.equals(change.path("_id").asString())) return change;
        throw new AssertionError("missing Stremio change for " + id);
    }


    @Test
    void stremioPushesMostRecentInProgressEpisodeAsCurrentVideo() throws Exception {
        String access = accessToken();
        var ep = new java.util.LinkedHashMap<String, Object>();
        ep.put("season", 1); ep.put("episode", 2); ep.put("name", "The Kingsroad"); ep.put("runtime", 30);
        var md = new java.util.LinkedHashMap<>(metadata(1399, "tv", "Game of Thrones", "tt0944947", 121361, "/got.jpg", 60, "2011-04-17",
                List.of(), List.of(ep), null));
        cacheMetadata(access, md);
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(
                Map.of("canonicalKey", "show:tmdb:1399:s1:e2", "status", "in_progress", "playCount", 0,
                        "maxProgressPct", 50.0, "lastWatchedAt", now, "updatedAt", now))));
        String ttg = "tt0944947";
        var videos = List.of(ttg + ":1:1", ttg + ":1:2");
        String watched = WatchedBitField.empty(videos).encode();
        UpstreamStub.route("GET /stremio-link/api/v2/create", "{\"result\":{\"code\":\"P1\",\"link\":\"https://link.stremio.com/?code=P1\"}}");
        UpstreamStub.route("GET /stremio-link/api/v2/read", "{\"result\":{\"authKey\":\"stremio-progress\"}}");
        UpstreamStub.route("POST /stremio-api/api/datastoreGet", """
                {"result":[{"_id":"%s","type":"series","name":"Game of Thrones","state":{"watched":"%s","lastWatched":"2026-11-06T10:00:00.000Z"}}]}
                """.formatted(ttg, watched));
        UpstreamStub.route("GET /cinemeta/meta/series/" + ttg + ".json",
                "{\"meta\":{\"videos\":[{\"id\":\"%s:1:1\",\"season\":1,\"episode\":1},{\"id\":\"%s:1:2\",\"season\":1,\"episode\":2}]}}".formatted(ttg, ttg));
        UpstreamStub.route("POST /stremio-api/api/datastorePut", "{\"result\":{\"success\":true}}");

        call("POST", "/api/v1/integrations/stremio/link", access, null);
        var conn = call("POST", "/api/v1/integrations/stremio/link/P1?syncDirection=TWO_WAY", access, null);
        var report = call("POST", "/api/v1/integrations/servers/" + conn.body().get("id").asString() + "/sync", access, null);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        var changes = json.readTree(UpstreamStub.sent("POST", "/stremio-api/api/datastorePut").getLast().body()).get("changes");
        var series = findChange(changes, ttg).get("state");
        assertThat(series.get("video_id").asString()).isEqualTo(ttg + ":1:2");
        assertThat(series.get("timeOffset").asLong()).isEqualTo(900000L);
        assertThat(series.get("duration").asLong()).isEqualTo(1800000L);
    }
}
