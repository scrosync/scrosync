package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import com.scrosync.catalog.MetadataService;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

class AccountAndMetadataTest extends ApiTest {

    @Autowired
    MetadataService metadataService;

    @Autowired
    TransactionTemplate tx;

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
    void manyDevicesCanReadTheAccountAtOnce() throws Exception {
        String email = email();
        String access = register(email).get("accessToken").asString();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var calls = IntStream.range(0, 40).mapToObj(i -> pool.submit(() -> call("GET", "/api/v1/account", access, null))).toList();
            for (var c : calls) {
                var r = c.get(20, TimeUnit.SECONDS);
                assertThat(r.status()).isEqualTo(200);
                assertThat(r.body().get("email").asString()).isEqualTo(email);
            }
        }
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
        assertThat(metadataService.get(user(access), 1399, "tv").orElseThrow().title()).isEqualTo("Game of Thrones");
        assertThat(call("POST", "/api/v1/metadata/cache", access, Map.of("tmdbId", 0, "mediaType", "tv")).status()).isEqualTo(400);
        assertThat(call("GET", "/api/v1/metadata/tv/1399", access, null).status()).isEqualTo(404);
    }

    @Test
    void metadataOlderThanSixMonthsIsHiddenAndPurged() throws Exception {
        String access = accessToken();
        cacheMetadata(access, metadata(9999, "movie", "Expired Cache Movie", "tt9999999", null, "/old.jpg", 90, "2000-01-01",
                List.of(), List.of(), null));
        db.sql("UPDATE media_metadata_cache SET refreshed_at = now() - interval '181 days' WHERE tmdb_id = 9999").update();

        assertThat(metadataService.get(user(access), 9999, "movie")).isEmpty();
        assertThat(metadataService.findTitle(user(access), "tt9999999", "imdb_id", "movie")).isEmpty();
        assertThat(metadataService.search(user(access), "Expired Cache Movie", "movie", null, null).orElseThrow().get("results").size()).isZero();
        assertThat(metadataService.purgeExpired()).isGreaterThanOrEqualTo(1);
        assertThat(db.sql("SELECT count(*) FROM media_metadata_cache WHERE tmdb_id = 9999").query(Integer.class).single()).isZero();
    }

    @Test
    void cachingMetadataRefreshesExistingRows() throws Exception {
        String access = accessToken();
        cacheMetadata(access, metadata(9997, "movie", "Fresh Cache", null, null, "/fresh.jpg", 90, "2001-01-01",
                List.of(), List.of(), null));
        assertThat(metadataService.get(user(access), 9997, "movie").orElseThrow().title()).isEqualTo("Fresh Cache");

        cacheMetadata(access, metadata(9997, "movie", "Refreshed Cache", null, null, "/fresh.jpg", 90, "2001-01-01",
                List.of(), List.of(), null));
        assertThat(metadataService.get(user(access), 9997, "movie").orElseThrow().title()).isEqualTo("Refreshed Cache");
    }

    @Test
    void metadataNeverReachesAnotherUserAndIsDroppedInE2ee() throws Exception {
        String owner = accessToken();
        String other = accessToken();
        cacheMetadata(owner, metadata(9996, "movie", "Owner Title", "tt9999996", null, "/owner.jpg", 90, "2001-01-01",
                List.of(), List.of(), null));
        assertThat(metadataService.get(user(other), 9996, "movie")).isEmpty();
        assertThat(metadataService.findTitle(user(other), "tt9999996", "imdb_id", "movie")).isEmpty();
        assertThat(metadataService.search(user(other), "Owner Title", "movie", null, null).orElseThrow().get("results").size()).isZero();

        cacheMetadata(other, metadata(9996, "movie", "Other Title", "tt9999996", null, "https://static.tvmaze.com/x.jpg", 90, "2001-01-01",
                List.of(), List.of(), null));
        assertThat(metadataService.get(user(owner), 9996, "movie").orElseThrow().title()).isEqualTo("Owner Title");

        String salt = Base64.getEncoder().encodeToString(new byte[16]);
        assertThat(call("PUT", "/api/v1/account/privacy", owner, Map.of("privacyMode", "E2EE", "e2eeSalt", salt)).status()).isEqualTo(204);
        assertThat(metadataService.get(user(owner), 9996, "movie")).isEmpty();
        assertThat(metadataService.get(user(other), 9996, "movie")).isPresent();
        // A device that has not seen the switch yet still pushes: refused, nothing stored.
        var late = call("POST", "/api/v1/metadata/cache", owner, Map.of("tmdbId", 9996, "mediaType", "movie", "title", "Owner Title"));
        assertThat(late.status()).isEqualTo(409);
        assertThat(metadataService.get(user(owner), 9996, "movie")).isEmpty();
    }

    @Test
    void metadataSentDuringTheSwitchToE2eeIsNotKept() throws Exception {
        String access = accessToken();
        UUID user = user(access);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var late = tx.execute(t -> {
                db.sql("UPDATE users SET privacy_mode = 'E2EE' WHERE id = :user").param("user", user).update();
                var sent = pool.submit(() -> call("POST", "/api/v1/metadata/cache", access, Map.of("tmdbId", 1, "mediaType", "movie", "title", "Private Title")).status());
                try {
                    sent.get(1, TimeUnit.SECONDS);
                } catch (Exception waiting) {
                    // Expected: the write waits for the switch to finish.
                }
                db.sql("DELETE FROM media_metadata_cache WHERE user_id = :user").param("user", user).update();
                return sent;
            });
            assertThat(late.get()).isEqualTo(409);
        }
        assertThat(metadataService.get(user, 1, "movie")).isEmpty();
    }

    private UUID user(String access) throws Exception {
        return UUID.fromString(accessUserId(access));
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

        var cleared = call("PUT", "/api/v1/account/metadata-keys", access, java.util.Collections.singletonMap("sealed", null));
        assertThat(cleared.status()).isEqualTo(200);
        assertThat(cleared.body().get("sealed").isNull()).isTrue();
        assertThat(cleared.body().get("updatedAt").asString()).isNotBlank();
        var afterClear = call("GET", "/api/v1/account/metadata-keys", access, null);
        assertThat(afterClear.body().get("sealed").isNull()).isTrue();
        assertThat(afterClear.body().get("updatedAt").asString()).isNotBlank();
        assertThat(db.sql("SELECT count(*) FROM user_metadata_keys WHERE user_id = CAST(:id AS uuid) AND sealed IS NULL")
                .param("id", accessUserId(access)).query(Integer.class).single()).isEqualTo(1);
    }

    @Test
    void metadataKeyTombstoneIsSharedWithOtherDevices() throws Exception {
        String email = email();
        var reg = call("POST", "/api/v1/auth/register", null, Map.of("email", email, "password", PASSWORD));
        String first = reg.body().get("accessToken").asString();
        var login = call("POST", "/api/v1/auth/login", null, Map.of("email", email, "password", PASSWORD));
        String second = login.body().get("accessToken").asString();

        assertThat(call("PUT", "/api/v1/account/metadata-keys", first, Map.of("sealed", "c2VhbGVk")).status()).isEqualTo(200);
        assertThat(call("GET", "/api/v1/account/metadata-keys", second, null).body().get("sealed").asString()).isEqualTo("c2VhbGVk");
        var cleared = call("PUT", "/api/v1/account/metadata-keys", first, java.util.Collections.singletonMap("sealed", null));
        assertThat(cleared.status()).isEqualTo(200);
        var seen = call("GET", "/api/v1/account/metadata-keys", second, null).body();
        assertThat(seen.get("sealed").isNull()).isTrue();
        assertThat(seen.get("updatedAt").asString()).isNotBlank();
    }

    @Test
    void userSecretsAreSyncedAsOpaqueCiphertextAndTombstoned() throws Exception {
        String access = accessToken();
        String other = accessToken();

        var empty = call("GET", "/api/v1/account/secrets", access, null);
        assertThat(empty.status()).isEqualTo(200);
        assertThat(empty.body().size()).isZero();
        assertThat(call("GET", "/api/v1/account/secrets/scrobble.token.1", access, null).body().get("sealed").isNull()).isTrue();

        assertThat(call("PUT", "/api/v1/account/secrets/Bad!", access, Map.of("sealed", "c2VhbGVk")).status()).isEqualTo(400);
        assertThat(call("PUT", "/api/v1/account/secrets/scrobble.token.1", access, Map.of("sealed", "not base64!!")).status()).isEqualTo(400);
        var saved = call("PUT", "/api/v1/account/secrets/scrobble.token.1", access, Map.of("sealed", "c2VhbGVk"));
        assertThat(saved.status()).isEqualTo(200);
        assertThat(saved.body().get("sealed").asString()).isEqualTo("c2VhbGVk");
        assertThat(saved.body().get("updatedAt").asString()).isNotBlank();

        var got = call("GET", "/api/v1/account/secrets/scrobble.token.1", access, null);
        assertThat(got.body().get("sealed").asString()).isEqualTo("c2VhbGVk");
        assertThat(call("GET", "/api/v1/account/secrets/scrobble.token.1", other, null).body().get("sealed").isNull()).isTrue();
        assertThat(call("GET", "/api/v1/account/secrets/scrobble.token.1", null, null).status()).isEqualTo(401);
        assertThat(call("GET", "/api/v1/account/secrets", access, null).body().size()).isEqualTo(1);

        var tombstone = call("PUT", "/api/v1/account/secrets/scrobble.token.1", access, java.util.Collections.singletonMap("sealed", null));
        assertThat(tombstone.status()).isEqualTo(200);
        assertThat(tombstone.body().get("sealed").isNull()).isTrue();
        assertThat(tombstone.body().get("updatedAt").asString()).isNotBlank();
        assertThat(call("GET", "/api/v1/account/secrets", access, null).body().get(0).get("sealed").isNull()).isTrue();

        assertThat(call("DELETE", "/api/v1/account/secrets/scrobble.token.1", access, null).status()).isEqualTo(204);
        assertThat(call("GET", "/api/v1/account/secrets", access, null).body().size()).isZero();
    }

    @Test
    void switchingToE2eeRemovesWhatConnectorsStored() throws Exception {
        String access = accessToken();
        var created = call("POST", "/api/v1/integrations/servers", access, Map.of(
                "type", "JELLYFIN", "baseUrl", "https://jellyfin.example", "token", "jf-secret", "externalUserId", "u1"));
        assertThat(created.status()).isEqualTo(201);
        assertThat(db.sql("SELECT count(*) FROM external_connections WHERE user_id = CAST(:id AS uuid)")
                .param("id", accessUserId(access)).query(Integer.class).single()).isEqualTo(1);

        // The note that a title was marked on the media server names the title too.
        db.sql("INSERT INTO echo_suppressions (user_id, source, canonical_key, expires_at) VALUES (CAST(:id AS uuid), 'jellyfin', 'movie:tmdb:603', now())")
                .param("id", accessUserId(access)).update();

        String salt = Base64.getEncoder().encodeToString(new byte[16]);
        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "E2EE", "e2eeSalt", salt)).status()).isEqualTo(204);
        for (String table : List.of("external_connections", "echo_suppressions")) {
            assertThat(db.sql("SELECT count(*) FROM " + table + " WHERE user_id = CAST(:id AS uuid)")
                    .param("id", accessUserId(access)).query(Integer.class).single()).as(table).isZero();
        }
    }

    @Test
    void deletingAccountRequiresPasswordAndCascades() throws Exception {
        String email = email();
        var reg = call("POST", "/api/v1/auth/register", null, Map.of("email", email, "password", PASSWORD));
        assertThat(reg.status()).isEqualTo(201);
        String access = reg.body().get("accessToken").asString();
        String userId = reg.body().get("userId").asString();

        assertThat(call("DELETE", "/api/v1/account", access, Map.of("password", "wrong-password")).status()).isEqualTo(401);
        assertThat(call("DELETE", "/api/v1/account", access, Map.of("password", PASSWORD)).status()).isEqualTo(204);
        assertThat(db.sql("SELECT count(*) FROM users WHERE id = CAST(:id AS uuid)").param("id", userId).query(Integer.class).single()).isZero();
        assertThat(call("POST", "/api/v1/auth/register", null, Map.of("email", email, "password", PASSWORD)).status()).isEqualTo(201);
    }

    private String accessUserId(String access) throws Exception {
        return call("GET", "/api/v1/account", access, null).body().get("id").asString();
    }

    @Test
    void exportReturnsTheAccountInTheBackupFormat() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        var export = call("GET", "/api/v1/export/json", access, null);
        assertThat(export.status()).isEqualTo(200);
        assertThat(export.body().get("format").asString()).isEqualTo("scrosync");
        assertThat(export.body().get("mediaStates").get(0).get("canonicalKey").asString()).isEqualTo("movie:tmdb:603");
        assertThat(call("GET", "/api/v1/export/json", null, null).status()).isEqualTo(401);
    }
}
