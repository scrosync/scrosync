package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.List;
import java.util.Map;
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

        var start = call("POST", "/api/v1/integrations/trackers/TRAKT/start", access, null);
        assertThat(start.body().get("userCode").asString()).isEqualTo("ABCD1234");
        assertThat(call("POST", "/api/v1/integrations/trackers/TRAKT/complete", access, Map.of("deviceCode", "dev-1")).status()).isEqualTo(202);
        UpstreamStub.route("POST /trakt/oauth/device/token", "{\"access_token\":\"trakt-user-token\",\"refresh_token\":\"r\"}");
        var conn = call("POST", "/api/v1/integrations/trackers/TRAKT/complete", access, Map.of("deviceCode", "dev-1"));
        assertThat(conn.status()).isEqualTo(201);
        assertThat(conn.body().get("syncDirection").asString()).isEqualTo("OUTBOUND");
        assertThat(UpstreamStub.sent("POST", "/trakt/oauth/device/token").getLast().body()).contains("\"client_secret\":\"trakt-secret\"");

        String id = conn.body().get("id").asString();
        var report = call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
        assertThat(report.body().get("exported").asInt()).isEqualTo(3);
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
        assertThat(call("POST", "/api/v1/integrations/trackers/SIMKL/start", access, null).body().get("deviceCode").asString()).isEqualTo("PIN42");
        String id = call("POST", "/api/v1/integrations/trackers/SIMKL/complete", access, Map.of("deviceCode", "PIN42")).body().get("id").asString();
        assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("exported").asInt()).isEqualTo(1);
        assertThat(UpstreamStub.sent("POST", "/simkl/sync/history").getLast().body()).contains("\"tmdb\":603");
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
}
