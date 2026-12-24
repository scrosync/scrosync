package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import com.scrosync.integrations.IntegrationSyncScheduler;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;

/** How connector runs are scheduled, kept apart from each other and ended, whatever the other service does. */
class ConnectorSyncTest extends ApiTest {

    @Autowired
    IntegrationSyncScheduler scheduler;

    @Autowired
    DataSource dataSource;

    @Autowired
    ApplicationContext context;

    /** The scheduler takes every connection in the database, so other tests' connections must be gone. */
    @BeforeEach
    void onlyOwnConnections() {
        db.sql("DELETE FROM external_connections").update();
    }

    private static void await(String what, Callable<Boolean> condition) throws Exception {
        for (var end = Instant.now().plus(Duration.ofSeconds(15)); Instant.now().isBefore(end); Thread.sleep(50)) {
            if (condition.call()) return;
        }
        throw new AssertionError("Timed out waiting until " + what);
    }

    private String jellyfin(String access, String path) throws Exception {
        var conn = call("POST", "/api/v1/integrations/servers", access, Map.of("type", "JELLYFIN", "baseUrl", UpstreamStub.baseUrl() + path,
                "token", "key", "externalUserId", "u1", "syncDirection", "TWO_WAY"));
        assertThat(conn.status()).as(String.valueOf(conn.body())).isEqualTo(201);
        return conn.body().get("id").asString();
    }

    private Res sync(String access, String id) throws Exception {
        return call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null);
    }

    private Map<String, Object> row(String id) {
        return db.sql("SELECT status, last_synced_at, last_attempt_at, claimed_until FROM external_connections WHERE id = CAST(:id AS uuid)")
                .param("id", id).query().singleRow();
    }

    private static final String ONE_MOVIE = """
            {"Items":[{"Id":"m1","Type":"Movie","Name":"The Matrix","ProviderIds":{"Tmdb":"603"},
              "UserData":{"Played":true,"LastPlayedDate":"2026-11-01T20:00:00Z"}}],"TotalRecordCount":1}""";

    @Test
    void aSlowServiceDelaysNeitherOtherUsersNorTheSchedulerAndRunsOnce() throws Exception {
        String slow = accessToken(), quick = accessToken();
        var release = new CountDownLatch(1);
        UpstreamStub.route("GET /stremio-link/api/v2/read", "{\"result\":{\"authKey\":\"slow\"}}");
        UpstreamStub.ROUTES.put("POST /stremio-api/api/datastoreGet", (q, b) -> {
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return "{\"result\":[]}";
        });
        String slowId = call("POST", "/api/v1/integrations/stremio/link/S1", slow, null).body().get("id").asString();
        UpstreamStub.route("GET /quick/Items", ONE_MOVIE);
        String quickId = jellyfin(quick, "/quick");
        // The slow one has waited longest, so it goes first.
        db.sql("UPDATE external_connections SET last_attempt_at = now() - interval '2 days' WHERE id = CAST(:id AS uuid)").param("id", slowId).update();
        db.sql("UPDATE external_connections SET last_attempt_at = now() - interval '1 day' WHERE id = CAST(:id AS uuid)").param("id", quickId).update();
        int before = UpstreamStub.sent("POST", "/stremio-api/api/datastoreGet").size();
        try {
            var tick = Thread.ofVirtual().start(scheduler::syncDueConnections);
            await("the slow service was called", () -> UpstreamStub.sent("POST", "/stremio-api/api/datastoreGet").size() > before);
            await("the other user's connection synced", () -> "OK".equals(row(quickId).get("status")));
            assertThat(state(quick, "movie:tmdb:603").get("status").asString()).isEqualTo("completed");
            assertThat(tick.join(Duration.ofSeconds(5))).as("the scheduler thread is free for other jobs").isTrue();

            var second = sync(slow, slowId);
            assertThat(second.status()).isEqualTo(409);
            assertThat(second.body().get("error").asString()).isEqualTo("SYNC_RUNNING");
            scheduler.syncDueConnections();
            assertThat(UpstreamStub.sent("POST", "/stremio-api/api/datastoreGet")).hasSize(before + 1);
        } finally {
            release.countDown();
        }
        await("the slow connection finished", () -> "OK".equals(row(slowId).get("status")));
        assertThat(row(slowId).get("claimed_until")).isNull();
        assertThat(sync(slow, slowId).status()).isEqualTo(200);
    }

    @Test
    void aUserWithManySlowServersTakesOneTurnLikeEverybodyElse() throws Exception {
        String many = accessToken(), one = accessToken();
        var release = new CountDownLatch(1);
        List<String> slow = List.of("/slow1", "/slow2");
        for (String path : slow) {
            UpstreamStub.ROUTES.put("GET " + path + "/Items", (q, b) -> {
                try {
                    release.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return ONE_MOVIE;
            });
            jellyfin(many, path);
        }
        UpstreamStub.route("GET /quick2/Items", ONE_MOVIE);
        String quick = jellyfin(one, "/quick2");
        scheduler.syncDueConnections();
        await("the other user's connection synced", () -> "OK".equals(row(quick).get("status")));
        release.countDown();
        await("the user's first server synced", () -> db.sql("SELECT count(*) FROM external_connections WHERE status = 'OK'").query(Long.class).single() == 2);
        assertThat(slow.stream().mapToInt(p -> UpstreamStub.sent("GET", p + "/Items").size()).sum()).as("one server per turn").isEqualTo(1);
        scheduler.syncDueConnections();
        await("the second server synced", () -> db.sql("SELECT count(*) FROM external_connections WHERE status = 'OK'").query(Long.class).single() == 3);
    }

    @Test
    void aClaimLeftByAStoppedProcessEndsByItself() throws Exception {
        String access = accessToken();
        UpstreamStub.route("GET /claimed/Items", ONE_MOVIE);
        String id = jellyfin(access, "/claimed");
        db.sql("UPDATE external_connections SET claimed_until = now() + interval '1 minute' WHERE id = CAST(:id AS uuid)").param("id", id).update();
        assertThat(sync(access, id).status()).isEqualTo(409);
        db.sql("UPDATE external_connections SET claimed_until = now() - interval '1 second' WHERE id = CAST(:id AS uuid)").param("id", id).update();
        assertThat(sync(access, id).status()).isEqualTo(200);
    }

    @Test
    void aFailedFirstSyncEndsAsErrorAndIsTriedAgainOnScheduleOnly() throws Exception {
        String access = accessToken();
        String[] answer = {"{\"Items\":[" + " ".repeat(33 * 1024 * 1024) + "],\"TotalRecordCount\":0}"};
        UpstreamStub.ROUTES.put("GET /huge/Items", (q, b) -> answer[0]);
        String id = jellyfin(access, "/huge");
        var tooLarge = sync(access, id);
        assertThat(tooLarge.status()).as(String.valueOf(tooLarge.body())).isEqualTo(502);
        assertThat(tooLarge.body().get("error").asString()).isEqualTo("UPSTREAM_ERROR");
        assertThat(row(id)).containsEntry("status", "ERROR").containsEntry("last_synced_at", null).containsEntry("claimed_until", null);

        // An answer nobody expected must end the run too.
        answer[0] = "";
        sync(access, id);
        assertThat(row(id)).containsEntry("status", "ERROR").containsEntry("claimed_until", null);

        answer[0] = ONE_MOVIE;
        int before = UpstreamStub.sent("GET", "/huge/Items").size();
        scheduler.syncDueConnections();
        Thread.sleep(500);
        assertThat(UpstreamStub.sent("GET", "/huge/Items")).as("not due yet").hasSize(before);
        db.sql("UPDATE external_connections SET last_attempt_at = now() - interval '2 hours' WHERE id = CAST(:id AS uuid)").param("id", id).update();
        scheduler.syncDueConnections();
        await("the connection synced", () -> "OK".equals(row(id).get("status")));
        assertThat(row(id).get("last_synced_at")).isNotNull();
    }

    @Test
    void strictE2eeTakesNoNewConnections() throws Exception {
        String access = accessToken();
        UpstreamStub.route("GET /stremio-link/api/v2/create", "{\"result\":{\"code\":\"E\",\"link\":\"https://link.stremio.com/?code=E\"}}");
        UpstreamStub.route("GET /stremio-link/api/v2/read", "{\"result\":{\"authKey\":\"k\"}}");
        UpstreamStub.route("GET /plextv/api/v2/pins/5", "{\"id\":5,\"authToken\":\"plex-token\"}");
        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "E2EE", "e2eeSalt", "AAAAAAAAAAAAAAAAAAAAAA==")).status()).isEqualTo(204);
        var server = Map.of("type", "JELLYFIN", "baseUrl", UpstreamStub.baseUrl() + "/jf", "token", "key", "externalUserId", "u1");
        for (var refused : List.of(call("POST", "/api/v1/integrations/servers", access, server),
                call("POST", "/api/v1/integrations/stremio/link/E", access, null),
                call("POST", "/api/v1/integrations/plex/pin/5", access, Map.of("baseUrl", UpstreamStub.baseUrl() + "/plex")),
                call("POST", "/api/v1/integrations/trackers/ANILIST/complete", access, Map.of("token", "t")))) {
            assertThat(refused.status()).as(String.valueOf(refused.body())).isEqualTo(409);
            assertThat(refused.body().get("error").asString()).isEqualTo("E2EE_ENABLED");
        }
        assertThat(db.sql("SELECT count(*) FROM external_connections").query(Long.class).single()).isZero();
    }

    @Test
    void lineBreaksInAPastedTokenAreDropped() throws Exception {
        String access = accessToken();
        UpstreamStub.route("GET /wrapped/Items", ONE_MOVIE);
        var conn = call("POST", "/api/v1/integrations/servers", access, Map.of("type", "JELLYFIN", "baseUrl", UpstreamStub.baseUrl() + "/wrapped",
                "token", " abc\r\ndef\n", "externalUserId", "u1"));
        assertThat(sync(access, conn.body().get("id").asString()).status()).isEqualTo(200);
        assertThat(UpstreamStub.sent("GET", "/wrapped/Items").getLast().headers().getFirst("Authorization")).isEqualTo("MediaBrowser Token=\"abcdef\"");
    }

    @Test
    void theUpgradeRecordsWhatTrackersAlreadyHaveAndKeepsOneConnectionEach() {
        String schema = "upgrade_" + UUID.randomUUID().toString().replace("-", "");
        Flyway.configure().dataSource(dataSource).schemas(schema).target("18?").load().migrate();
        var user = UUID.randomUUID();
        var older = UUID.randomUUID();
        var newer = UUID.randomUUID();
        var fresh = UUID.randomUUID();
        db.sql("INSERT INTO " + schema + ".users (id, email_hash, password_hash) VALUES (:u, :hash, 'x')").param("u", user).param("hash", "a".repeat(64)).update();
        String connection = "INSERT INTO " + schema + ".external_connections (id, user_id, type, sync_direction, last_synced_at, created_at) VALUES (:id, :u, :type, 'TWO_WAY', CAST(:synced AS timestamptz), CAST(:created AS timestamptz))";
        db.sql(connection).param("id", older).param("u", user).param("type", "TRAKT").param("synced", "2026-12-01T00:00:00Z").param("created", "2026-10-01T00:00:00Z").update();
        db.sql(connection).param("id", newer).param("u", user).param("type", "TRAKT").param("synced", null).param("created", "2026-11-01T00:00:00Z").update();
        db.sql(connection).param("id", fresh).param("u", user).param("type", "SIMKL").param("synced", null).param("created", "2026-11-01T00:00:00Z").update();
        String state = "INSERT INTO " + schema + ".canonical_media_state (user_id, canonical_key, status, last_watched_at, updated_at, sync_rev) VALUES (:u, :key, :status, CAST(:at AS timestamptz), now(), 1)";
        db.sql(state).param("u", user).param("key", "movie:tmdb:1").param("status", "completed").param("at", "2026-11-20T00:00:00Z").update();
        db.sql(state).param("u", user).param("key", "movie:tmdb:2").param("status", "completed").param("at", "2026-12-02T00:00:00Z").update();
        db.sql(state).param("u", user).param("key", "show:tmdb:3:s1:e1").param("status", "in_progress").param("at", "2026-11-20T00:00:00Z").update();

        Flyway.configure().dataSource(dataSource).schemas(schema).load().migrate();

        assertThat(db.sql("SELECT id FROM " + schema + ".external_connections WHERE type = 'TRAKT'").query(UUID.class).list()).containsExactly(newer);
        assertThat(db.sql("SELECT connection_id || ' ' || canonical_key || ' ' || action FROM " + schema + ".media_server_pushes ORDER BY 1").query(String.class).list())
                .containsExactly(newer + " movie:tmdb:1 WATCHED", newer + " show:tmdb:3:s1:e1 PROGRESS");
    }

    @Test
    void aConnectionClaimedElsewhereDoesNotTakeTheUsersTurn() throws Exception {
        String access = accessToken();
        UpstreamStub.route("GET /free/Items", ONE_MOVIE);
        String claimed = jellyfin(access, "/claimed"), free = jellyfin(access, "/free");
        db.sql("UPDATE external_connections SET last_attempt_at = now() - interval '1 hour'").update();
        db.sql("UPDATE external_connections SET last_attempt_at = now() - interval '2 hours', claimed_until = now() + interval '1 minute' WHERE id = CAST(:id AS uuid)")
                .param("id", claimed).update();
        scheduler.syncDueConnections();
        await("the free connection synced", () -> "OK".equals(row(free).get("status")));
    }

    @Test
    void stoppingTheServerReleasesARunningConnection() throws Exception {
        var started = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        UpstreamStub.ROUTES.put("GET /hanging/Items", (q, b) -> {
            started.countDown();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return ONE_MOVIE;
        });
        String id = jellyfin(accessToken(), "/hanging");
        // A scheduler of its own: the shared one must go on for the other tests.
        var own = context.getAutowireCapableBeanFactory().createBean(IntegrationSyncScheduler.class);
        own.syncDueConnections();
        started.await();
        Thread.sleep(1500); // the pool checks a database connection only after it was idle for a while
        context.getAutowireCapableBeanFactory().destroyBean(own);
        release.countDown();
        assertThat(row(id).get("status")).isEqualTo("ERROR");
        assertThat(row(id).get("claimed_until")).isNull();
    }
}
