package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class AccountAndMetadataTest extends ApiTest {

    @Test
    void switchingToE2eeDropsPlaintextAndBumpsTheRevision() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        String salt = Base64.getEncoder().encodeToString(new byte[16]);

        var put = call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "E2EE", "e2eeSalt", salt));
        assertThat(put.status()).isEqualTo(204);

        var account = call("GET", "/api/v1/account", access, null).body();
        assertThat(account.get("privacyMode").asString()).isEqualTo("E2EE");
        assertThat(account.get("e2eeSalt").asString()).isEqualTo(salt);
        var pulled = pullAll(access);
        assertThat(pulled.get("mediaStates").size()).isZero();
        assertThat(pulled.get("currentRev").asLong()).isEqualTo(2);
    }

    @Test
    void settingTheSaltInTheSameModeKeepsDataAndTheSaltIsSetOnce() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        String first = Base64.getEncoder().encodeToString(new byte[16]);
        String second = Base64.getEncoder().encodeToString(new byte[] {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16});

        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "HYBRID", "e2eeSalt", first)).status()).isEqualTo(204);
        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "HYBRID", "e2eeSalt", second)).status()).isEqualTo(204);

        assertThat(call("GET", "/api/v1/account", access, null).body().get("e2eeSalt").asString()).isEqualTo(first);
        var pulled = pullAll(access);
        assertThat(pulled.get("mediaStates").size()).isEqualTo(1);
        assertThat(pulled.get("currentRev").asLong()).isEqualTo(1);
    }

    @Test
    void showMetadataIsFetchedOnceThenServedFromTheCache() throws Exception {
        String access = accessToken();
        int before = TmdbStub.REQUESTS.get();
        var show = call("GET", "/api/v1/metadata/tv/1399", access, null);
        assertThat(show.status()).isEqualTo(200);
        assertThat(show.body().get("imdbId").asString()).isEqualTo("tt0944947");
        assertThat(show.body().get("episodes").size()).isEqualTo(7);
        assertThat(show.body().get("nextEpisode").get("airDate").asString()).isEqualTo("2099-01-01");
        int fetched = TmdbStub.REQUESTS.get() - before;
        assertThat(fetched).isEqualTo(2);

        assertThat(call("GET", "/api/v1/metadata/tv/1399", access, null).body().get("title").asString()).isEqualTo("Game of Thrones");
        assertThat(TmdbStub.REQUESTS.get() - before).isEqualTo(fetched);

        assertThat(call("GET", "/api/v1/metadata/tv/999999", access, null).status()).isEqualTo(404);
    }

    @Test
    void searchPassesARegionalLanguageAndRejectsAMalformedOne() throws Exception {
        String access = accessToken();
        assertThat(call("GET", "/api/v1/metadata/search?q=The%20Matrix&type=movie", access, null).body().get("results").get(0).get("id").asInt()).isEqualTo(603);
        assertThat(call("GET", "/api/v1/metadata/search?q=x&type=movie&language=hindi", access, null).status()).isEqualTo(400);
    }

    @Test
    void exportReturnsTheAccountInTheBackupFormatAndFindMapsImdbToTmdb() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        var export = call("GET", "/api/v1/export/json", access, null);
        assertThat(export.status()).isEqualTo(200);
        assertThat(export.body().get("format").asString()).isEqualTo("streamsync");
        assertThat(export.body().get("mediaStates").get(0).get("canonicalKey").asString()).isEqualTo("movie:tmdb:603");
        assertThat(call("GET", "/api/v1/export/json", null, null).status()).isEqualTo(401);

        assertThat(call("GET", "/api/v1/metadata/find/tt0133093?type=movie", access, null).body().get("tmdbId").asInt()).isEqualTo(603);
        assertThat(call("GET", "/api/v1/metadata/find/tt0000001?type=movie", access, null).status()).isEqualTo(404);
    }
}
