package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

class TrackersTest extends ApiTest {

    private void watched(String access, String... keys) throws Exception {
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", java.util.Arrays.stream(keys)
                .map(k -> Map.<String, Object>of("canonicalKey", k, "status", "completed", "playCount", 1, "lastWatchedAt", now, "updatedAt", now)).toList()));
    }

    @Test
    void traktDeviceFlowThenPushesOnlyNewCompletedPlays() throws Exception {
        String access = accessToken();
        watched(access, "movie:tmdb:603", "show:tmdb:1399:s1:e1", "show:tmdb:1399:s1:e2");
        UpstreamStub.route("POST /trakt/oauth/device/code", """
                {"device_code":"dev-1","user_code":"ABCD1234","verification_url":"https://trakt.tv/activate","expires_in":600,"interval":5}""");
        UpstreamStub.route("POST /trakt/oauth/device/token", "{}");
        UpstreamStub.route("POST /trakt/sync/history", "{\"added\":{}}");
        UpstreamStub.route("GET /trakt/sync/history", """
                [
                  {"type":"movie","watched_at":"2026-11-01T10:00:00Z","movie":{"title":"Inception","ids":{"tmdb":27205}}},
                  {"type":"episode","watched_at":"2026-11-02T10:00:00Z","show":{"title":"Game of Thrones","ids":{"tmdb":1399}},
                   "episode":{"season":1,"number":3}}
                ]""");
        UpstreamStub.route("GET /trakt/sync/playback", """
                [{"type":"episode","progress":42.0,"paused_at":"2026-11-03T10:00:00Z",
                  "show":{"title":"Game of Thrones","ids":{"tmdb":1399}},"episode":{"season":1,"number":4}}]""");

        var start = call("POST", "/api/v1/integrations/trackers/TRAKT/start", access, null);
        assertThat(start.body().get("userCode").asString()).isEqualTo("ABCD1234");
        assertThat(call("POST", "/api/v1/integrations/trackers/TRAKT/complete", access, Map.of("deviceCode", "dev-1")).status()).isEqualTo(202);
        UpstreamStub.route("POST /trakt/oauth/device/token", "{\"access_token\":\"trakt-user-token\",\"refresh_token\":\"r\"}");
        var conn = call("POST", "/api/v1/integrations/trackers/TRAKT/complete", access, Map.of("deviceCode", "dev-1"));
        assertThat(conn.status()).isEqualTo(201);
        assertThat(conn.body().get("syncDirection").asString()).isEqualTo("TWO_WAY");
        assertThat(UpstreamStub.sent("POST", "/trakt/oauth/device/token").getLast().body()).contains("\"client_secret\":\"trakt-secret\"");

        String id = conn.body().get("id").asString();
        var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(report.body().get("imported").asInt()).isEqualTo(3);
        assertThat(report.body().get("exported").asInt()).isEqualTo(3);
        assertThat(state(access, "movie:tmdb:27205").get("status").asString()).isEqualTo("completed");
        assertThat(state(access, "show:tmdb:1399:s1:e3").get("status").asString()).isEqualTo("completed");
        assertThat(state(access, "show:tmdb:1399:s1:e4").get("status").asString()).isEqualTo("in_progress");
        String body = UpstreamStub.sent("POST", "/trakt/sync/history").getLast().body();
        assertThat(body).contains("\"tmdb\":603").contains("\"tmdb\":1399").contains("\"number\":1").contains("\"number\":2");
        // Nothing new since the last push: nothing sent.
        int before = UpstreamStub.sent("POST", "/trakt/sync/history").size();
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("exported").asInt()).isZero();
        assertThat(UpstreamStub.sent("POST", "/trakt/sync/history")).hasSize(before);
    }

    @Test
    void simklPinFlowPushesHistory() throws Exception {
        String access = accessToken();
        watched(access, "movie:tmdb:603");
        UpstreamStub.route("GET /simkl/oauth/pin", "{\"user_code\":\"PIN42\",\"verification_url\":\"https://simkl.com/pin\"}");
        UpstreamStub.route("GET /simkl/oauth/pin/PIN42", "{\"result\":\"OK\",\"access_token\":\"simkl-token\"}");
        UpstreamStub.route("POST /simkl/sync/history", "{}");
        UpstreamStub.route("GET /simkl/sync/activities", "{\"all\":\"2026-12-01T00:00:00Z\"}");
        UpstreamStub.route("GET /simkl/sync/all-items", """
                {"shows":[{"last_watched_at":"2026-11-05T10:00:00Z","last_watched":"S01E01","show":{"title":"Game of Thrones","ids":{"tmdb":1399}},
                  "seasons":[{"number":1,"episodes":[{"number":1,"watched_at":"2026-11-05T10:00:00Z"}]}]}],"movies":[]}""");
        UpstreamStub.route("GET /simkl/sync/playback/episodes", """
                [{"progress":35.0,"paused_at":"2026-11-06T10:00:00Z","show":{"title":"Game of Thrones","ids":{"tmdb":1399}},
                  "episode":{"season":1,"number":2}}]""");
        assertThat(call("POST", "/api/v1/integrations/trackers/SIMKL/start", access, null).body().get("deviceCode").asString()).isEqualTo("PIN42");
        String id = call("POST", "/api/v1/integrations/trackers/SIMKL/complete", access, Map.of("deviceCode", "PIN42")).body().get("id").asString();
        var simklReport = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(simklReport.body().get("imported").asInt()).isEqualTo(2);
        assertThat(simklReport.body().get("exported").asInt()).isEqualTo(1);
        assertThat(UpstreamStub.sent("POST", "/simkl/sync/history").getLast().body()).contains("\"tmdb\":603");
        assertThat(state(access, "show:tmdb:1399:s1:e1").get("status").asString()).isEqualTo("completed");
        assertThat(state(access, "show:tmdb:1399:s1:e2").get("status").asString()).isEqualTo("in_progress");
    }

    @Test
    void anilistPushesProgressOnlyForAnExactTitleMatch() throws Exception {
        String access = accessToken();
        cacheMetadata(access, metadata(1399, "tv", "Game of Thrones", "tt0944947", 121361, "/got.jpg", 60, "2011-04-17",
                List.of(), List.of(episode(1, 1, "Winter Is Coming", "2011-04-17")), null));
        watched(access, "show:tmdb:1399:s1:e1", "show:tmdb:1399:s1:e2", "show:tmdb:1399:s0:e1");
        UpstreamStub.ROUTES.put("POST /anilist", (q, b) -> b.contains("SaveMediaListEntry") ? "{\"data\":{\"SaveMediaListEntry\":{\"id\":1}}}"
                : "{\"data\":{\"Media\":{\"id\":77,\"title\":{\"english\":\"Game of Thrones\",\"romaji\":\"x\"}}}}");
        assertThat(call("POST", "/api/v1/integrations/trackers/ANILIST/start", access, null).body().get("verificationUrl").asString())
                .contains("client_id=anilist-client");
        String id = call("POST", "/api/v1/integrations/trackers/ANILIST/complete", access, Map.of("token", "anilist-token")).body().get("id").asString();
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("exported").asInt()).isEqualTo(1);
        List<UpstreamStub.Request> saves = UpstreamStub.sent("POST", "/anilist").stream().filter(r -> r.body().contains("SaveMediaListEntry")).toList();
        // Specials (season 0) do not count towards AniList progress.
        assertThat(saves.getLast().body()).contains("\"id\":77").contains("\"p\":2");
    }

    @Test
    void anilistNeverLowersProgressAndOneOddTitleStopsNothing() throws Exception {
        String access = accessToken();
        for (var show : Map.of(9001, "Far Ahead", 9002, "Not Anime", 9003, "Behind", 9004, "Still Airing").entrySet()) {
            cacheMetadata(access, metadata(show.getKey(), "tv", show.getValue(), null, null, null, 24, "2020-01-01", List.of(), List.of(), null));
        }
        watched(access, "show:imdb:tt9000001:s1:e1", "movie:tmdb:603", "show:tmdb:9001:s1:e1", "show:tmdb:9002:s1:e1",
                "show:tmdb:9003:s1:e1", "show:tmdb:9003:s1:e2", "show:tmdb:9004:s1:e1");
        UpstreamStub.ROUTES.put("POST /anilist", (q, b) -> {
            // The real API refuses a date without its parts.
            if (b.contains("MediaListCollection")) return b.contains("completedAt { year month day }") ? "{\"data\":{\"MediaListCollection\":{\"lists\":[]}}}" : "!400";
            if (b.contains("Viewer")) return "{\"data\":{\"Viewer\":{\"id\":42}}}";
            if (b.contains("SaveMediaListEntry")) return "{\"data\":{\"SaveMediaListEntry\":{\"id\":1}}}";
            if (b.contains("Far Ahead")) return "{\"data\":{\"Media\":{\"id\":1,\"episodes\":28,\"title\":{\"english\":\"Far Ahead\"},\"mediaListEntry\":{\"progress\":28}}}}";
            if (b.contains("Behind")) return "{\"data\":{\"Media\":{\"id\":3,\"episodes\":12,\"title\":{\"english\":\"Behind\"},\"mediaListEntry\":{\"progress\":1}}}}";
            if (b.contains("Still Airing")) return "{\"data\":{\"Media\":{\"id\":4,\"episodes\":null,\"title\":{\"english\":\"Still Airing\"},\"mediaListEntry\":null}}}";
            return "!404 {\"errors\":[{\"message\":\"Not Found.\",\"status\":404}],\"data\":{\"Media\":null}}";
        });
        String id = connect(access, "ANILIST", Map.of("token", "anilist-token"));
        int before = UpstreamStub.sent("POST", "/anilist").size();
        var report = sync(access, id);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(report.body().get("status").asString()).isEqualTo("OK");
        var saves = UpstreamStub.sent("POST", "/anilist").stream().skip(before).filter(r -> r.body().contains("SaveMediaListEntry"))
                .map(r -> json.readTree(r.body()).get("variables").toString()).toList();
        assertThat(saves).hasSize(2).anyMatch(v -> v.contains("\"id\":3") && v.contains("\"p\":2")).anyMatch(v -> v.contains("\"id\":4") && v.contains("\"p\":1"));

        // Everything is settled now: no more searches until there is a new play.
        int settled = UpstreamStub.sent("POST", "/anilist").size();
        sync(access, id);
        assertThat(UpstreamStub.sent("POST", "/anilist").stream().skip(settled)).noneMatch(r -> r.body().contains("search"));

        // AniList answers 400 instead of 401 when the token has expired.
        UpstreamStub.route("POST /anilist", "!400 {\"data\":null,\"errors\":[{\"message\":\"Invalid token\",\"status\":400}]}");
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("NEEDS_REAUTH");
    }

    private String connect(String access, String type, Map<String, ?> body) throws Exception {
        var conn = call("POST", "/api/v1/integrations/trackers/" + type + "/complete", access, body);
        assertThat(conn.status()).as(String.valueOf(conn.body())).isEqualTo(201);
        return conn.body().get("id").asString();
    }

    private Res sync(String access, String id) throws Exception {
        return call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
    }

    private String connectionStatus(String access) throws Exception {
        return call("GET", "/api/v1/integrations/servers", access, null).body().get(0).get("status").asString();
    }

    private void traktRoutes(String token) {
        UpstreamStub.PAGES.remove("GET /trakt/sync/history");
        UpstreamStub.ROUTES.remove("GET /trakt/sync/last_activities");
        UpstreamStub.route("POST /trakt/oauth/device/token", token);
        UpstreamStub.route("GET /trakt/sync/history", "[]");
        UpstreamStub.route("GET /trakt/sync/playback", "[]");
        UpstreamStub.route("POST /trakt/sync/history", "{\"added\":{}}");
    }

    private void playedAt(String access, String key, String at) throws Exception {
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d",
                "watchEvents", List.of(Map.of("clientEventId", key + at, "canonicalKey", key, "watchedAt", at, "status", "completed", "updatedAt", now)),
                "mediaStates", List.of(Map.of("canonicalKey", key, "status", "completed", "playCount", 1, "lastWatchedAt", at, "updatedAt", now))));
    }

    @Test
    void playsRecordedLateOrDuringAnOutageAreSentOnce() throws Exception {
        String access = accessToken();
        traktRoutes("{\"access_token\":\"t\",\"refresh_token\":\"r\",\"expires_in\":86400}");
        String id = connect(access, "TRAKT", Map.of("deviceCode", "d"));
        assertThat(sync(access, id).status()).isEqualTo(200);
        String synced = call("GET", "/api/v1/integrations/servers", access, null).body().get(0).get("lastSyncedAt").asString();

        // Watched the day before the last sync, but only read from the streaming service now, while Trakt is down.
        playedAt(access, "movie:tmdb:603", Instant.now().minusSeconds(86_400).toString());
        UpstreamStub.route("POST /trakt/sync/history", "!503");
        assertThat(sync(access, id).status()).isEqualTo(502);
        assertThat(connectionStatus(access)).isEqualTo("ERROR");
        assertThat(call("GET", "/api/v1/integrations/servers", access, null).body().get(0).get("lastSyncedAt").asString()).isEqualTo(synced);

        UpstreamStub.route("POST /trakt/sync/history", "{\"added\":{}}");
        assertThat(sync(access, id).body().get("exported").asInt()).isEqualTo(1);
        assertThat(UpstreamStub.sent("POST", "/trakt/sync/history").getLast().body()).contains("\"tmdb\":603");
        assertThat(sync(access, id).body().get("exported").asInt()).isZero();

        // Starting it again is not a second play; finishing it is.
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d",
                "watchEvents", List.of(Map.of("clientEventId", "again", "canonicalKey", "movie:tmdb:603", "watchedAt", now, "status", "in_progress",
                        "progressPct", 10, "updatedAt", now)),
                "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed", "playCount", 1, "lastWatchedAt", now, "updatedAt", now))));
        assertThat(sync(access, id).body().get("exported").asInt()).isZero();
        playedAt(access, "movie:tmdb:603", Instant.now().toString());
        assertThat(sync(access, id).body().get("exported").asInt()).isEqualTo(1);
    }

    @Test
    void aSyncWaitsWhenTraktAsksForFewerRequests() throws Exception {
        String access = accessToken();
        traktRoutes("{\"access_token\":\"t\",\"refresh_token\":\"r\",\"expires_in\":86400}");
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", IntStream.range(1, 4).mapToObj(i -> Map.of("canonicalKey", "show:tmdb:920" + i + ":s1:e1",
                "status", "in_progress", "playCount", 0, "maxProgressPct", 40.0, "lastWatchedAt", now, "updatedAt", now)).toList()));
        // The real limit is one POST per second.
        var last = new AtomicLong(Long.MIN_VALUE);
        UpstreamStub.ROUTES.put("POST /trakt/scrobble/pause", (q, b) -> {
            long t = System.nanoTime();
            if (last.get() != Long.MIN_VALUE && t - last.get() < 900_000_000L) return "!429";
            last.set(t);
            return "{}";
        });
        var report = sync(access, connect(access, "TRAKT", Map.of("deviceCode", "d"))).body();
        assertThat(report.get("status").asString()).isEqualTo("OK");
        assertThat(report.get("exported").asInt()).isEqualTo(3);
    }

    @Test
    void aFilmWatchedOnTwoDaysInARowIsSentTwice() throws Exception {
        String access = accessToken();
        traktRoutes("{\"access_token\":\"t\",\"refresh_token\":\"r\",\"expires_in\":86400}");
        String id = connect(access, "TRAKT", Map.of("deviceCode", "d"));
        for (String day : List.of("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z")) {
            push(access, Map.of("deviceId", "d",
                    "watchEvents", List.of(Map.of("clientEventId", day, "canonicalKey", "movie:tmdb:701", "watchedAt", day, "timestampPrecision", "day_only",
                            "status", "completed", "updatedAt", Instant.now().toString())),
                    "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:701", "status", "completed", "playCount", 1, "lastWatchedAt", day,
                            "updatedAt", Instant.now().toString()))));
            assertThat(sync(access, id).body().get("exported").asInt()).as(day).isEqualTo(1);
            assertThat(sync(access, id).body().get("exported").asInt()).as(day).isZero();
        }
    }

    @Test
    void aTitleTraktRefusesDoesNotFailEverySync() throws Exception {
        String access = accessToken();
        traktRoutes("{\"access_token\":\"t\",\"refresh_token\":\"r\",\"expires_in\":86400}");
        String now = Instant.now().toString();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "show:tmdb:9100:s1:e1", "status", "in_progress",
                "playCount", 0, "maxProgressPct", 40.0, "lastWatchedAt", now, "updatedAt", now))));
        UpstreamStub.route("POST /trakt/scrobble/pause", "!404");
        String id = connect(access, "TRAKT", Map.of("deviceCode", "d"));
        int before = UpstreamStub.sent("POST", "/trakt/scrobble/pause").size();
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("OK");
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("OK");
        assertThat(UpstreamStub.sent("POST", "/trakt/scrobble/pause")).hasSize(before + 1);
    }

    @Test
    void traktTokensAreRefreshedAndAnEndedSignInAsksToReconnect() throws Exception {
        String access = accessToken();
        traktRoutes("{\"access_token\":\"first\",\"refresh_token\":\"r1\",\"expires_in\":60}");
        String id = connect(access, "TRAKT", Map.of("deviceCode", "d"));
        UpstreamStub.route("POST /trakt/oauth/token", "{\"access_token\":\"second\",\"refresh_token\":\"r2\",\"expires_in\":60}");
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("OK");
        assertThat(UpstreamStub.sent("POST", "/trakt/oauth/token").getLast().body()).contains("\"refresh_token\":\"r1\"").contains("\"grant_type\":\"refresh_token\"");
        assertThat(UpstreamStub.sent("GET", "/trakt/sync/history").getLast().headers().getFirst("Authorization")).isEqualTo("Bearer second");

        // Each refresh token works once, so the next refresh must use the new one.
        UpstreamStub.route("POST /trakt/oauth/token", "{\"access_token\":\"third\",\"refresh_token\":\"r3\",\"expires_in\":60}");
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("OK");
        assertThat(UpstreamStub.sent("POST", "/trakt/oauth/token").getLast().body()).contains("\"refresh_token\":\"r2\"");

        // Trakt being down is not a lost sign-in.
        UpstreamStub.route("POST /trakt/oauth/token", "!503");
        assertThat(sync(access, id).status()).isEqualTo(502);
        assertThat(connectionStatus(access)).isEqualTo("ERROR");

        UpstreamStub.route("POST /trakt/oauth/token", "!400 {\"error\":\"invalid_grant\"}");
        var refused = sync(access, id);
        assertThat(refused.status()).isEqualTo(200);
        assertThat(refused.body().get("status").asString()).isEqualTo("NEEDS_REAUTH");
        assertThat(connectionStatus(access)).isEqualTo("NEEDS_REAUTH");

        // Connecting again keeps the one connection and what it already sent.
        UpstreamStub.route("POST /trakt/oauth/device/token", "{\"access_token\":\"fourth\",\"refresh_token\":\"r4\",\"expires_in\":86400}");
        assertThat(connect(access, "TRAKT", Map.of("deviceCode", "d2"))).isEqualTo(id);
        assertThat(call("GET", "/api/v1/integrations/servers", access, null).body().size()).isEqualTo(1);
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("OK");
        assertThat(connectionStatus(access)).isEqualTo("OK");
    }

    @Test
    void aSignInWithoutARefreshTokenWorksUntilTraktRefusesIt() throws Exception {
        String access = accessToken();
        traktRoutes("{\"access_token\":\"old\"}");
        String id = connect(access, "TRAKT", Map.of("deviceCode", "d"));
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("OK");
        UpstreamStub.route("GET /trakt/sync/history", "!401");
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("NEEDS_REAUTH");
    }

    @Test
    void traktHistoryIsReadToTheEndAndOnlyWhenItChanged() throws Exception {
        String access = accessToken();
        traktRoutes("{\"access_token\":\"t\",\"refresh_token\":\"r\",\"expires_in\":86400}");
        String[] changed = {"2026-11-01T00:00:00.000Z"};
        UpstreamStub.ROUTES.put("GET /trakt/sync/last_activities", (q, b) ->
                "{\"movies\":{\"watched_at\":\"" + changed[0] + "\"},\"episodes\":{\"watched_at\":\"2026-10-01T00:00:00.000Z\"}}");
        UpstreamStub.PAGES.put("GET /trakt/sync/history", 60);
        UpstreamStub.ROUTES.put("GET /trakt/sync/history", (q, b) -> {
            var page = java.util.regex.Pattern.compile("page=(\\d+)").matcher(q);
            assertThat(page.find()).isTrue();
            return "[{\"type\":\"movie\",\"watched_at\":\"2026-01-01T10:00:00Z\",\"movie\":{\"title\":\"M\",\"ids\":{\"tmdb\":" + (70_000 + Integer.parseInt(page.group(1))) + "}}}]";
        });
        String id = connect(access, "TRAKT", Map.of("deviceCode", "d"));
        int before = UpstreamStub.sent("GET", "/trakt/sync/history").size();
        assertThat(sync(access, id).body().get("imported").asInt()).isEqualTo(60);
        assertThat(sync(access, id).body().get("exported").asInt()).isZero();
        assertThat(UpstreamStub.sent("GET", "/trakt/sync/history")).as("no second read of an unchanged history").hasSize(before + 60);
        changed[0] = "2026-11-02T00:00:00.000Z";
        sync(access, id);
        assertThat(UpstreamStub.sent("GET", "/trakt/sync/history")).hasSize(before + 120);
    }

    @Test
    void simklPlaysSurviveAFailedImportAndABadId() throws Exception {
        String access = accessToken();
        UpstreamStub.route("GET /simkl/oauth/pin/P2", "{\"result\":\"OK\",\"access_token\":\"simkl-token\"}");
        UpstreamStub.route("GET /simkl/sync/activities", "{\"all\":\"2026-12-02T00:00:00Z\"}");
        UpstreamStub.route("GET /simkl/sync/playback/episodes", "[]");
        UpstreamStub.route("GET /simkl/sync/all-items", """
                {"shows":[],"movies":[
                  {"last_watched_at":"2026-11-05T10:00:00Z","movie":{"title":"Bad","ids":{"imdb":"https://www.imdb.com/title/tt1/"}}},
                  {"last_watched_at":"2026-11-05T10:00:00Z","movie":{"title":"Good","ids":{"tmdb":27205}}}]}""");
        String id = connect(access, "SIMKL", Map.of("deviceCode", "P2"));
        // The import fails: this user's revision row is missing.
        long rev = db.sql("DELETE FROM user_sync_state WHERE user_id = (SELECT user_id FROM external_connections WHERE id = CAST(:id AS uuid)) RETURNING current_rev")
                .param("id", id).query(Long.class).single();
        assertThat(sync(access, id).status()).isEqualTo(500);
        assertThat(connectionStatus(access)).isEqualTo("ERROR");
        db.sql("INSERT INTO user_sync_state (user_id, current_rev) SELECT user_id, :rev FROM external_connections WHERE id = CAST(:id AS uuid)")
                .param("rev", rev).param("id", id).update();

        var report = sync(access, id);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(report.body().get("imported").asInt()).isEqualTo(1);
        assertThat(state(access, "movie:tmdb:27205").get("status").asString()).isEqualTo("completed");

        UpstreamStub.route("GET /simkl/sync/activities", "!401");
        assertThat(sync(access, id).body().get("status").asString()).isEqualTo("NEEDS_REAUTH");
    }

    @Test
    void anilistPullFillsEpisodeGapsFromExactTitleMatch() throws Exception {
        String access = accessToken();
        cacheMetadata(access, metadata(1399, "tv", "Game of Thrones", "tt0944947", 121361, "/got.jpg", 60, "2011-04-17",
                List.of(), List.of(episode(1, 1, "Winter Is Coming", "2011-04-17"), episode(1, 2, "The Kingsroad", "2011-04-24")), null));
        UpstreamStub.ROUTES.put("POST /anilist", (q, b) -> {
            if (b.contains("Viewer")) return "{\"data\":{\"Viewer\":{\"id\":42}}}";
            if (b.contains("MediaListCollection") && !b.contains("completedAt { year month day }")) return "!400";
            if (b.contains("MediaListCollection")) return """
                    {"data":{"MediaListCollection":{"lists":[{"entries":[{"id":1,"status":"COMPLETED","progress":2,
                      "updatedAt":1760000000,"completedAt":{"year":2025,"month":9,"day":3},"media":{"id":77,"title":{"english":"Game of Thrones","romaji":"x"},"episodes":2}}]}]}}}
                    """;
            if (b.contains("SaveMediaListEntry")) return "{\"data\":{\"SaveMediaListEntry\":{\"id\":1}}}";
            return "{\"data\":{\"Media\":{\"id\":77,\"title\":{\"english\":\"Game of Thrones\",\"romaji\":\"x\"}}}}";
        });
        String id = call("POST", "/api/v1/integrations/trackers/ANILIST/complete", access, Map.of("token", "anilist-token")).body().get("id").asString();
        var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(report.status()).as(String.valueOf(report.body())).isEqualTo(200);
        assertThat(report.body().get("imported").asInt()).isEqualTo(2);
        assertThat(state(access, "show:tmdb:1399:s1:e1").get("status").asString()).isEqualTo("completed");
        assertThat(state(access, "show:tmdb:1399:s1:e2").get("status").asString()).isEqualTo("completed");
        assertThat(state(access, "show:tmdb:1399:s1:e2").get("lastWatchedAt").asString()).startsWith("2025-09-03T00:00");
    }
}
