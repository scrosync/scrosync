package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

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

    /** One line per step: a report, or "+30" for 30 minutes later. */
    @ParameterizedTest
    @ValueSource(strings = {
            "tautulli play 0 | tautulli watched 85 | +18 | tautulli pause 95 | tautulli resume 95 | tautulli stop 100",
            "plex media.play - | plex media.scrobble 90 | +11 | plex media.pause 95 | plex media.resume 95 | plex media.stop 99",
            "plex media.play - | plex media.scrobble 90 | +11 | plex media.stop -",
            "jellyfin PlaybackStart 0 | jellyfin PlaybackProgress 50 | jellyfin PlaybackStop 85 | +60 | jellyfin PlaybackStart 85 | jellyfin PlaybackProgress 90 | jellyfin PlaybackStop 100",
            "emby playback.start 0 | emby playback.stop 85 | emby item.markplayed - | +60 | emby playback.start 85 | emby playback.stop 100",
            "kodi start 0 | kodi stop 85 | +120 | kodi start 85 | kodi pause 90 | kodi stop 100",
            "mpv start 0 | mpv pause 82 | mpv stop 82 | +30 | mpv start 82 | mpv stop 100",
            "stremio start 0 | stremio pause 40 | stremio stop 85 | +60 | stremio start 85 | stremio stop 100",
    })
    void oneViewingIsOnePlay(String steps) throws Exception {
        String access = accessToken();
        replay(access, steps);
        assertThat(state(access, "movie:tmdb:603").get("playCount").asInt()).isEqualTo(1);
        // Nothing is left open that a later report could close as another play.
        assertThat(pullAll(access).get("watchEvents")).noneSatisfy(e -> assertThat(e.get("status").asString() + e.get("deleted").asBoolean()).isEqualTo("in_progressfalse"));
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "tautulli play 0 | tautulli watched 85 | tautulli stop 100 | +100 | tautulli play 0 | tautulli watched 85 | tautulli stop 100",
            "plex media.play - | plex media.scrobble 90 | plex media.stop - | +100 | plex media.play - | plex media.scrobble 90 | plex media.stop -",
            "jellyfin PlaybackStart 0 | jellyfin PlaybackStop 100 | +100 | jellyfin PlaybackStart 0 | jellyfin PlaybackStop 95",
            "kodi start 0 | kodi stop 100 | +200 | kodi start 70 | kodi stop 100",
            "stremio start 0 | stremio stop 90 | +100 | stremio start 2 | stremio stop 90",
            "kodi stop 100 | +1000 | kodi stop 100",
    })
    void aRewatchIsASecondPlay(String steps) throws Exception {
        String access = accessToken();
        replay(access, steps);
        assertThat(state(access, "movie:tmdb:603").get("playCount").asInt()).isEqualTo(2);
    }

    private void replay(String access, String steps) throws Exception {
        Map<String, String> tokens = new java.util.HashMap<>();
        for (String scope : List.of("WEBHOOK_PLEX", "WEBHOOK_JELLYFIN", "WEBHOOK_EMBY", "SCROBBLE_API", "STREMIO_ADDON")) tokens.put(scope, integrationToken(access, scope));
        for (String step : steps.split(" \\| ")) {
            if (step.startsWith("+")) {
                // Event ids hold the minute of the play, so they must change with it.
                db.sql("UPDATE watch_events SET watched_at = watched_at - make_interval(mins => :min), client_event_id = md5(client_event_id || random()) WHERE user_id = :user")
                        .param("min", Integer.parseInt(step.substring(1))).param("user", userId(access)).update();
                continue;
            }
            String[] p = step.split(" ");
            Double pct = p[2].equals("-") ? null : Double.valueOf(p[2]);
            var r = switch (p[0]) {
                case "tautulli" -> call("POST", "/api/v1/integrations/webhook/plex/" + tokens.get("WEBHOOK_PLEX"), null,
                        Map.of("source", "tautulli", "event", p[1], "media_type", "movie", "tmdb_id", "603", "progress", p[2]));
                case "plex" -> call("POST", "/api/v1/integrations/webhook/plex/" + tokens.get("WEBHOOK_PLEX"), null, Map.of("event", p[1], "Metadata",
                        with(Map.of("type", "movie", "title", "The Matrix", "duration", 1000, "Guid", List.of(Map.of("id", "tmdb://603"))), "viewOffset", pct == null ? null : pct * 10)));
                case "jellyfin" -> call("POST", "/api/v1/integrations/webhook/jellyfin/" + tokens.get("WEBHOOK_JELLYFIN"), null, Map.of("NotificationType", p[1],
                        "ItemType", "Movie", "Provider_tmdb", "603", "RunTimeTicks", 1000, "PlaybackPositionTicks", pct * 10, "PlayedToCompletion", p[1].equals("PlaybackStop")));
                case "emby" -> call("POST", "/api/v1/integrations/webhook/emby/" + tokens.get("WEBHOOK_EMBY"), null, Map.of("Event", p[1],
                        "Item", Map.of("Type", "Movie", "RunTimeTicks", 1000, "ProviderIds", Map.of("Tmdb", "603")), "PlaybackInfo", pct == null ? Map.of() : Map.of("PositionTicks", pct * 10)));
                case "stremio" -> call("GET", "/stremio/" + tokens.get("STREMIO_ADDON") + "/player/movie/scrosync:tmdb:603/action=" + p[1] + "&currentTime=" + p[2] + "&duration=100.json", null, null);
                default -> call("POST", "/api/v1/scrobble/" + p[1], tokens.get("SCROBBLE_API"), Map.of("type", "movie", "tmdbId", 603, "progress", pct, "source", p[0]));
            };
            assertThat(r.status()).as(step + " " + r.body()).isEqualTo(200);
        }
    }

    @Test
    void episodeWebhooksNeverGuessTheShow() throws Exception {
        String access = accessToken();
        String jellyfin = "/api/v1/integrations/webhook/jellyfin/" + integrationToken(access, "WEBHOOK_JELLYFIN");
        String mpv = integrationToken(access, "SCROBBLE_API");
        var dark = Map.of("NotificationType", "PlaybackStop", "ItemType", "Episode", "SeriesName", "DARK", "Provider_tvdb", "334824",
                "SeasonNumber", 1, "EpisodeNumber", 1, "PlayedToCompletion", true);
        var file = Map.of("type", "episode", "title", "dark", "season", 1, "episode", 1, "progress", 100, "source", "mpv");

        title(access, 62425, "Dark Matter");
        assertThat(call("POST", jellyfin, null, dark).body().get("status").asString()).isEqualTo("UNRESOLVED");
        // A file name is only a hint, so mpv still takes the best partial match.
        assertThat(scrobble("stop", mpv, file).get("canonicalKey").asString()).isEqualTo("show:tmdb:62425:s1:e1");

        title(access, 70523, "Dark");
        for (int i = 0; i < 6; i++) title(access, 62426 + i, "Dark Matter " + i);
        assertThat(call("POST", jellyfin, null, dark).body().get("canonicalKey").asString()).isEqualTo("show:tmdb:70523:s1:e1");
        assertThat(scrobble("stop", mpv, file).get("canonicalKey").asString()).isEqualTo("show:tmdb:70523:s1:e1");

        // Two shows with this title: nothing in the report says which one.
        title(access, 99, "Dark");
        assertThat(call("POST", jellyfin, null, dark).body().get("status").asString()).isEqualTo("UNRESOLVED");
    }

    private void title(String access, int tmdbId, String title) throws Exception {
        cacheMetadata(access, metadata(tmdbId, "tv", title, null, null, null, null, null, List.of(), List.of(), null));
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
