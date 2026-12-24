package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;

import com.scrosync.auth.IntegrationTokenService;
import com.scrosync.crypto.KeyRing;
import com.zaxxer.hikari.HikariDataSource;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import tools.jackson.databind.JsonNode;

/** Reset emails go through a real SMTP server (Mailpit) and are read back from its API. */
class PasswordResetTest extends ApiTest {

    static final GenericContainer<?> MAILPIT = new GenericContainer<>("axllent/mailpit:v1.35.1")
            .withExposedPorts(1025, 8025)
            .waitingFor(Wait.forHttp("/api/v1/info").forPort(8025));

    static {
        MAILPIT.start();
    }

    private static final Pattern LINK = Pattern.compile("(http://localhost:8080/reset-password\\?token=)([A-Za-z0-9_-]+)");
    private final HttpClient http = HttpClient.newHttpClient();

    @Autowired
    DataSource dataSource;

    @Autowired
    IntegrationTokenService tokens;

    @MockitoSpyBean
    PasswordEncoder passwords;

    @MockitoSpyBean
    KeyRing keyRing;

    @DynamicPropertySource
    static void smtp(DynamicPropertyRegistry registry) {
        registry.add("spring.mail.host", MAILPIT::getHost);
        registry.add("spring.mail.port", () -> MAILPIT.getMappedPort(1025));
        registry.add("spring.mail.properties.mail.smtp.auth", () -> "false");
        registry.add("spring.mail.properties.mail.smtp.starttls.required", () -> "false");
        registry.add("scrosync.mail-from", () -> "ScroSync <no-reply@scrosync.test>");
    }

    @Test
    void emailedLinkSetsANewPasswordOnceAndSignsEveryDeviceOut() throws Exception {
        String email = email();
        String oldRefresh = register(email).get("refreshToken").asString();

        assertThat(call("POST", "/api/v1/auth/password/forgot", null, Map.of("email", email.toUpperCase())).status()).isEqualTo(202);
        var link = LINK.matcher(mailTo(email, 1));
        assertThat(link.find()).isTrue();
        String token = link.group(2);

        String newPassword = "a brand new passphrase";
        assertThat(call("POST", "/api/v1/auth/password/reset", null, Map.of("token", token, "password", newPassword)).status()).isEqualTo(204);

        assertThat(call("POST", "/api/v1/auth/login", null, Map.of("email", email, "password", PASSWORD)).status()).isEqualTo(401);
        assertThat(call("POST", "/api/v1/auth/login", null, Map.of("email", email, "password", newPassword)).status()).isEqualTo(200);
        assertThat(call("POST", "/api/v1/auth/refresh", null, Map.of("refreshToken", oldRefresh)).status()).isEqualTo(401);

        var reused = call("POST", "/api/v1/auth/password/reset", null, Map.of("token", token, "password", "yet another passphrase"));
        assertThat(reused.status()).isEqualTo(400);
        assertThat(reused.body().get("error").asString()).isEqualTo("INVALID_RESET_TOKEN");
    }

    @Test
    void unknownEmailsGetTheSameAnswerAndInboxesAreNotFlooded() throws Exception {
        String unknown = email();
        assertThat(call("POST", "/api/v1/auth/password/forgot", null, Map.of("email", unknown)).status()).isEqualTo(202);

        String email = email();
        UUID user = UUID.fromString(register(email).get("userId").asString());
        for (int i = 0; i < 5; i++) {
            assertThat(call("POST", "/api/v1/auth/password/forgot", null, Map.of("email", email)).status()).isEqualTo(202);
        }
        assertThat(db.sql("SELECT count(*) FROM password_resets WHERE user_id = :u").param("u", user).query(Integer.class).single()).isEqualTo(3);
        mailTo(email, 3);
        assertThat(search(unknown).get("messages_count").asInt()).isZero();
    }

    @Test
    void aResetEndsOldAccessTokensAndKeepsIntegrations() throws Exception {
        String email = email();
        var session = register(email);
        String old = session.get("accessToken").asString();
        String webhook = integrationToken(old, "WEBHOOK_PLEX");
        assertThat(call("GET", "/api/v1/account", old, null).status()).isEqualTo(200);

        reset(session, "a brand new passphrase");

        assertThat(call("GET", "/api/v1/account", old, null).status()).isEqualTo(401);
        assertThat(call("POST", "/api/v1/tokens", old, Map.of("scope", "SCROBBLE_API")).status()).isEqualTo(401);
        assertThat(call("POST", "/api/v1/scrobble/start", old, Map.of("canonicalKey", "movie:tmdb:603")).status()).isEqualTo(401);
        var login = call("POST", "/api/v1/auth/login", null, Map.of("email", email, "password", "a brand new passphrase"));
        assertThat(call("GET", "/api/v1/account", login.body().get("accessToken").asString(), null).status()).isEqualTo(200);
        var refreshed = call("POST", "/api/v1/auth/refresh", null, Map.of("refreshToken", login.body().get("refreshToken").asString()));
        assertThat(call("GET", "/api/v1/account", refreshed.body().get("accessToken").asString(), null).status()).isEqualTo(200);
        assertThat(tokens.resolve(webhook, IntegrationTokenService.Scope.WEBHOOK_PLEX)).isPresent();
        assertThat(call("GET", "/api/v1/account", accessToken(), null).status()).as("other users").isEqualTo(200);
    }

    @Test
    void aLoginInFlightDoesNotSurviveAReset() throws Exception {
        String email = email();
        var session = register(email);
        var checked = new CountDownLatch(1);
        var resetDone = new CountDownLatch(1);
        doAnswer(call -> {
            Object matches = call.callRealMethod();
            checked.countDown();
            resetDone.await(20, TimeUnit.SECONDS);
            return matches;
        }).when(passwords).matches(eq(PASSWORD), any());

        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var login = pool.submit(() -> call("POST", "/api/v1/auth/login", null, Map.of("email", email, "password", PASSWORD)));
            assertThat(checked.await(20, TimeUnit.SECONDS)).isTrue();
            reset(session, "a brand new passphrase");
            resetDone.countDown();
            assertThat(login.get().status()).isEqualTo(401);
        }
        assertThat(liveSessions(session)).isZero();
    }

    /** Runs the reset in the middle of a refresh: both wait on a row this test holds, the refresh first. */
    @Test
    void aRefreshInFlightDoesNotSurviveAReset() throws Exception {
        var session = register(email());
        try (var pool = Executors.newVirtualThreadPerTaskExecutor(); var held = dataSource.getConnection()) {
            held.setAutoCommit(false);
            try (var lock = held.prepareStatement("SELECT id FROM refresh_tokens WHERE user_id = ? FOR UPDATE")) {
                lock.setObject(1, UUID.fromString(session.get("userId").asString()));
                lock.executeQuery();
            }
            var refresh = pool.submit(() -> call("POST", "/api/v1/auth/refresh", null, Map.of("refreshToken", session.get("refreshToken").asString())));
            awaitBlocked(1);
            var reset = pool.submit(() -> reset(session, "a brand new passphrase"));
            awaitBlocked(2);
            held.rollback();

            var refreshed = refresh.get(20, TimeUnit.SECONDS);
            reset.get(20, TimeUnit.SECONDS);
            assertThat(refreshed.status()).as("the refresh came first").isEqualTo(200);
            assertThat(call("POST", "/api/v1/auth/refresh", null, Map.of("refreshToken", refreshed.body().get("refreshToken").asString())).status()).isEqualTo(401);
            assertThat(call("GET", "/api/v1/account", refreshed.body().get("accessToken").asString(), null).status()).isEqualTo(401);
        }
        assertThat(liveSessions(session)).isZero();
    }

    @Test
    void theKeyStoreIsNeverCalledWithADatabaseConnectionInHand() throws Exception {
        var pool = dataSource.unwrap(HikariDataSource.class).getHikariPoolMXBean();
        var busy = new CopyOnWriteArrayList<Integer>();
        Answer<Object> watched = call -> {
            busy.add(pool.getActiveConnections());
            return call.callRealMethod();
        };
        doAnswer(watched).when(keyRing).wrap(any(), any(), any());
        doAnswer(watched).when(keyRing).unwrap(any(), any(), any());

        String email = email();
        String access = register(email).get("accessToken").asString();
        assertThat(call("GET", "/api/v1/account", access, null).body().get("email").asString()).isEqualTo(email);
        assertThat(call("POST", "/api/v1/integrations/servers", access, Map.of("type", "JELLYFIN", "baseUrl", "https://jellyfin.example",
                "token", "jf-secret", "externalUserId", "u1")).status()).isEqualTo(201);
        assertThat(call("POST", "/api/v1/auth/register", null, Map.of("email", email, "password", PASSWORD)).status()).isEqualTo(409);
        assertThat(busy).hasSizeGreaterThanOrEqualTo(3).containsOnly(0);
    }

    /** Resets through the real endpoint, with a link stored the way the emailed ones are. */
    private Void reset(JsonNode session, String password) throws Exception {
        String token = UUID.randomUUID().toString();
        db.sql("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (encode(sha256(convert_to(:token, 'UTF8')), 'hex'), :user, now() + interval '1 hour')")
                .param("token", token).param("user", UUID.fromString(session.get("userId").asString())).update();
        assertThat(call("POST", "/api/v1/auth/password/reset", null, Map.of("token", token, "password", password)).status()).isEqualTo(204);
        return null;
    }

    private int liveSessions(JsonNode session) {
        return db.sql("SELECT count(*) FROM refresh_tokens WHERE user_id = :u AND NOT revoked")
                .param("u", UUID.fromString(session.get("userId").asString())).query(Integer.class).single();
    }

    private void awaitBlocked(int queries) throws Exception {
        for (int i = 0; i < 200; i++) {
            if (db.sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'").query(Integer.class).single() >= queries) return;
            Thread.sleep(50);
        }
        throw new AssertionError("Fewer than " + queries + " blocked queries");
    }

    /** Waits until the inbox holds count messages for this address and returns the newest one's text. */
    private String mailTo(String address, int count) throws Exception {
        for (int i = 0; i < 100; i++) {
            JsonNode found = search(address);
            if (found.get("messages_count").asInt() >= count) {
                String id = found.get("messages").get(0).get("ID").asString();
                return get("/api/v1/message/" + id).get("Text").asString();
            }
            Thread.sleep(100);
        }
        throw new AssertionError("No reset email for " + address);
    }

    private JsonNode search(String address) throws Exception {
        return get("/api/v1/search?query=" + java.net.URLEncoder.encode("to:\"" + address + "\"", java.nio.charset.StandardCharsets.UTF_8));
    }

    private JsonNode get(String path) throws Exception {
        var uri = URI.create("http://" + MAILPIT.getHost() + ":" + MAILPIT.getMappedPort(8025) + path);
        return json.readTree(http.send(HttpRequest.newBuilder(uri).build(), BodyHandlers.ofString()).body());
    }
}
