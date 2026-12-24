package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ScrobbleAndWebhookTest extends ApiTest {

    @Test
    void scrobbleApiRecordsOnePlayAcrossSourcesAndThrottlesProgress() throws Exception {
        String access = accessToken();
        String token = integrationToken(access, "SCROBBLE_API");
        var movie = Map.of("type", "movie", "tmdbId", 603, "source", "mpv");

        assertThat(scrobble("start", token, with(movie, "progress", 5)).get("status").asString()).isEqualTo("RECORDED");
        assertThat(scrobble("pause", token, with(movie, "progress", 7)).get("status").asString()).isEqualTo("THROTTLED");
        assertThat(scrobble("pause", token, with(movie, "progress", 40)).get("status").asString()).isEqualTo("RECORDED");
        assertThat(state(access, "movie:tmdb:603").get("status").asString()).isEqualTo("in_progress");
        assertThat(scrobble("stop", token, with(movie, "progress", 85)).get("status").asString()).isEqualTo("RECORDED");
        // Same viewing reported by Kodi with the user's access token: one play, not two.
        var kodi = scrobble("stop", access, Map.of("canonicalKey", "movie:tmdb:603", "progress", 95, "source", "kodi"));
        assertThat(kodi.get("status").asString()).isEqualTo("DEDUPED");

        var s = state(access, "movie:tmdb:603");
        assertThat(s.get("status").asString()).isEqualTo("completed");
        assertThat(s.get("playCount").asInt()).isEqualTo(1);
        var events = pullAll(access).get("watchEvents");
        assertThat(events).anySatisfy(e -> assertThat(e.get("status").asString() + e.get("deleted").asBoolean()).isEqualTo("completedfalse"));
        assertThat(events).anySatisfy(e -> assertThat(e.get("status").asString() + e.get("deleted").asBoolean()).isEqualTo("in_progresstrue"));

        assertThat(call("POST", "/api/v1/scrobble/stop", "not-a-token", movie).status()).isEqualTo(401);
    }

    @Test
    void scrobbleApiResolvesImdbShowIdsAndTitles() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String token = integrationToken(access, "SCROBBLE_API");
        var byImdb = scrobble("stop", token, Map.of("type", "episode", "imdbId", "tt0944947", "season", 1, "episode", 1, "progress", 100));
        assertThat(byImdb.get("canonicalKey").asString()).isEqualTo("show:tmdb:1399:s1:e1");
        var byTitle = scrobble("stop", token, Map.of("type", "movie", "title", "The Matrix", "progress", 90));
        assertThat(byTitle.get("canonicalKey").asString()).isEqualTo("movie:tmdb:603");
    }

    @Test
    void jellyfinWebhookMapsEpisodeIdsFiltersUsersAndUnwatches() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String token = integrationToken(access, "WEBHOOK_JELLYFIN");
        // Lower-case keys on purpose: template casing varies.
        var stop = Map.of("notificationtype", "PlaybackStop", "ItemType", "Episode", "SeriesName", "Game of Thrones", "Provider_imdb", "tt1480055",
                "SeasonNumber", "1", "EpisodeNumber", "1", "PlayedToCompletion", "True", "NotificationUsername", "alice", "UserId", "u1");
        var r = call("POST", "/api/v1/integrations/webhook/jellyfin/" + token + "?user=alice", null, stop);
        assertThat(r.body().get("status").asString()).isEqualTo("RECORDED");
        assertThat(r.body().get("canonicalKey").asString()).isEqualTo("show:tmdb:1399:s1:e1");
        assertThat(call("POST", "/api/v1/integrations/webhook/jellyfin/" + token + "?user=bob", null, stop).body().get("status").asString())
                .isEqualTo("IGNORED_USER");
        assertThat(call("POST", "/api/v1/integrations/webhook/plex/" + token, null, stop).status()).isEqualTo(404);

        var unplayed = Map.of("NotificationType", "UserDataSaved", "SaveReason", "TogglePlayed", "Played", "False",
                "ItemType", "Episode", "SeriesName", "Game of Thrones", "Provider_imdb", "tt1480055", "SeasonNumber", "1", "EpisodeNumber", "1");
        assertThat(call("POST", "/api/v1/integrations/webhook/jellyfin/" + token, null, unplayed).body().get("status").asString()).isEqualTo("RECORDED");
        var s = state(access, "show:tmdb:1399:s1:e1");
        assertThat(s.get("status").isNull()).isTrue();
        assertThat(s.get("playCount").asInt()).isZero();
        assertThat(s.get("manualOverrideAt").isNull()).isFalse();
    }

    @Test
    void plexMultipartScrobbleRatingAndTautulli() throws Exception {
        String access = accessToken();
        String token = integrationToken(access, "WEBHOOK_PLEX");
        String payload = """
                {"event":"media.scrobble","Account":{"id":1,"title":"alice"},
                 "Metadata":{"type":"movie","title":"The Matrix","Guid":[{"id":"imdb://tt0133093"},{"id":"tmdb://603"}]}}""";
        var r = multipart("/api/v1/integrations/webhook/plex/" + token + "?user=alice", payload);
        assertThat(r.status()).as(String.valueOf(r.body())).isEqualTo(200);
        assertThat(r.body().get("status").asString()).isEqualTo("RECORDED");

        multipart("/api/v1/integrations/webhook/plex/" + token, payload.replace("media.scrobble", "media.rate").replace("{\"event\"", "{\"rating\":8,\"event\""));
        var s = state(access, "movie:tmdb:603");
        assertThat(s.get("userRating").asInt()).isEqualTo(8);
        assertThat(s.get("playCount").asInt()).isEqualTo(1);

        var tautulli = Map.of("source", "tautulli", "event", "watched", "media_type", "episode", "tmdb_id", "1399", "season", "2", "episode", "1", "user", "alice");
        var t = call("POST", "/api/v1/integrations/webhook/plex/" + token, null, tautulli).body();
        assertThat(t.get("canonicalKey").asString()).isEqualTo("show:tmdb:1399:s2:e1");
    }

    @Test
    void embyMarkPlayedResolvesEpisodeTvdbIdsAndE2eeTurnsWebhooksOff() throws Exception {
        String access = accessToken();
        seedMetadata(access);
        String token = integrationToken(access, "WEBHOOK_EMBY");
        var played = Map.of("Event", "item.markplayed", "User", Map.of("Name", "alice"),
                "Item", Map.of("Type", "Episode", "SeriesName", "Game of Thrones", "ParentIndexNumber", 1, "IndexNumber", 2, "ProviderIds", Map.of("Tvdb", "3254641")));
        var r = call("POST", "/api/v1/integrations/webhook/emby/" + token, null, played).body();
        assertThat(r.get("canonicalKey").asString()).isEqualTo("show:tmdb:1399:s1:e2");

        String salt = Base64.getEncoder().encodeToString(new byte[16]);
        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "E2EE", "e2eeSalt", salt)).status()).isEqualTo(204);
        assertThat(call("POST", "/api/v1/integrations/webhook/emby/" + token, null, played).body().get("status").asString()).isEqualTo("IGNORED_E2EE");
        assertThat(pullAll(access).get("watchEvents").size()).isZero();
    }

    @Test
    void manualUnwatchOnAnotherDeviceBeatsAnOlderWebhookPlay() throws Exception {
        String access = accessToken();
        String token = integrationToken(access, "SCROBBLE_API");
        scrobble("stop", token, Map.of("canonicalKey", "movie:tmdb:603", "progress", 100));
        String now = Instant.now().plusSeconds(1).toString();
        push(access, Map.of("deviceId", "phone", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "playCount", 0,
                "manualOverrideAt", now, "updatedAt", now))));
        var s = state(access, "movie:tmdb:603");
        assertThat(s.get("status").isNull()).isTrue();
        assertThat(s.get("playCount").asInt()).isZero();
    }

    @Test
    void idsThatDoNotFitAreRefusedNotStored() throws Exception {
        String access = accessToken();
        String token = integrationToken(access, "SCROBBLE_API");
        for (String key : List.of("show:tmdb:5:s99999999999:e1", "movie:tmdb:99999999999", "movie:tmdb:abc")) {
            var r = call("POST", "/api/v1/scrobble/stop", token, Map.of("canonicalKey", key, "progress", 100));
            assertThat(r.status()).as(key).isEqualTo(400);
            assertThat(r.body().get("error").asString()).isEqualTo("INVALID_CANONICAL_KEY");
        }
        String jellyfin = "/api/v1/integrations/webhook/jellyfin/" + integrationToken(access, "WEBHOOK_JELLYFIN");
        for (String tmdb : List.of("99999999999", "-3", "NaN")) {
            assertThat(call("POST", jellyfin, null, Map.of("NotificationType", "PlaybackStop", "ItemType", "Movie", "Provider_tmdb", tmdb, "PlayedToCompletion", true))
                    .body().get("status").asString()).as(tmdb).isEqualTo("UNRESOLVED");
        }
        assertThat(pullAll(access).get("watchEvents").size()).isZero();
    }

    private tools.jackson.databind.JsonNode scrobble(String action, String bearer, Map<String, ?> body) throws Exception {
        var r = call("POST", "/api/v1/scrobble/" + action, bearer, body);
        assertThat(r.status()).as(String.valueOf(r.body())).isEqualTo(200);
        return r.body();
    }

    private static Map<String, Object> with(Map<String, ?> base, String k, Object v) {
        var m = new java.util.HashMap<String, Object>(base);
        m.put(k, v);
        return m;
    }

    private Res multipart(String path, String payload) throws Exception {
        String boundary = "----scrosync";
        String body = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"payload\"\r\nContent-Type: application/json\r\n\r\n" + payload
                + "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"thumb\"; filename=\"thumb.jpg\"\r\nContent-Type: image/jpeg\r\n\r\nJPEG"
                + "\r\n--" + boundary + "--\r\n";
        return raw("POST", path, "multipart/form-data; boundary=" + boundary, body);
    }
}
