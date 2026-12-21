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
    void clientFetchedMetadataCanBeSyncedToTheCache() throws Exception {
        String access = accessToken();
        cacheMetadata(access, metadata(1399, "tv", "Game of Thrones", "tt0944947", 121361, "/got.jpg", 60, "2011-04-17",
                List.of("Drama"), List.of(episode(1, 1, "Winter Is Coming", "2011-04-17")), null));
        assertThat(db.sql("SELECT title FROM media_metadata_cache WHERE tmdb_id = 1399 AND media_type = 'tv'").query(String.class).single())
                .isEqualTo("Game of Thrones");
        assertThat(call("POST", "/api/v1/metadata/cache", access, Map.of("tmdbId", 0, "mediaType", "tv")).status()).isEqualTo(400);
        assertThat(call("GET", "/api/v1/metadata/tv/1399", access, null).status()).isEqualTo(404);
    }

    @Test
    void metadataKeysAreSyncedAsOpaqueCiphertext() throws Exception {
        String access = accessToken();
        var empty = call("GET", "/api/v1/account/metadata-keys", access, null);
        assertThat(empty.status()).isEqualTo(200);
        assertThat(empty.body().get("sealed").isNull()).isTrue();
        assertThat(call("PUT", "/api/v1/account/metadata-keys", access, Map.of("sealed", "not base64!!")).status()).isEqualTo(400);
        var saved = call("PUT", "/api/v1/account/metadata-keys", access, Map.of("sealed", "c2VhbGVk"));
        assertThat(saved.status()).isEqualTo(200);
        assertThat(saved.body().get("updatedAt").asString()).isNotBlank();
        var got = call("GET", "/api/v1/account/metadata-keys", access, null);
        assertThat(got.body().get("sealed").asString()).isEqualTo("c2VhbGVk");
        assertThat(call("GET", "/api/v1/account/metadata-keys", null, null).status()).isEqualTo(401);
    }

    @Test
    void exportReturnsTheAccountInTheBackupFormat() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        var export = call("GET", "/api/v1/export/json", access, null);
        assertThat(export.status()).isEqualTo(200);
        assertThat(export.body().get("format").asString()).isEqualTo("streamsync");
        assertThat(export.body().get("mediaStates").get(0).get("canonicalKey").asString()).isEqualTo("movie:tmdb:603");
        assertThat(call("GET", "/api/v1/export/json", null, null).status()).isEqualTo(401);
    }
}
