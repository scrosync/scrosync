package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

import com.scrosync.crypto.KeyRing;
import com.zaxxer.hikari.HikariDataSource;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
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
