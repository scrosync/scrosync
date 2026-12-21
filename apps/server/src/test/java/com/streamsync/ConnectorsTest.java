package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamsync.stremio.WatchedBitField;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ConnectorsTest extends ApiTest {

    @Test
    void jellyfinPullsPlaysPushesWatchedAndSuppressesTheEcho() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String now = Instant.now().toString();
        // Watched in StreamSync, unplayed on Jellyfin: must be pushed.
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

        // Jellyfin's own webhook for the item StreamSync just marked: ignored, so no second play.
        String hook = integrationToken(access, "WEBHOOK_JELLYFIN");
        var echo = call("POST", "/api/v1/integrations/webhook/jellyfin/" + hook, null, Map.of("NotificationType", "PlaybackStop",
                "ItemType", "Episode", "SeriesName", "Game of Thrones", "Provider_tvdb", "3254641", "SeasonNumber", 1, "EpisodeNumber", 2, "PlayedToCompletion", true));
        assertThat(echo.body().get("status").asString()).isEqualTo("IGNORED_ECHO");

        // A second sync is idempotent.
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("imported").asInt()).isZero();

        // Unwatched in StreamSync after Jellyfin's last play: Jellyfin gets unmarked and the old play is not re-imported.
        String later = Instant.now().plusSeconds(1).toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "playCount", 0,
                "manualOverrideAt", later, "updatedAt", later))));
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
        assertThat(pin.get("authUrl").asString()).contains("code=ABCD").contains("clientID=streamsync-");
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
        // 603 already has an exact play: the Stremio import must not add a second one. S1E3 is watched only in StreamSync.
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
}
