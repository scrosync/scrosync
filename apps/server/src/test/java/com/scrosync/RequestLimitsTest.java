package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/** The limits that hold before anybody is signed in, seen through the proxies people run. The test client itself is a private address. */
class RequestLimitsTest extends ApiTest {

    private static final int LIMIT = 5;
    private static final String LOGIN = "/api/v1/auth/login";

    @DynamicPropertySource
    static void limits(DynamicPropertyRegistry registry) {
        registry.add("scrosync.auth-rate-limit-per-minute", () -> LIMIT);
        registry.add("scrosync.trusted-proxies", () -> "private_ranges 198.51.100.0/24 2001:db8:ffff::/48,192.0.2.7");
        registry.add("scrosync.cors.allowed-origins", () -> "https://app.example.com");
    }

    private Res login(String path, String forwardedFor) throws Exception {
        return call("POST", path, null, Map.of("email", "nobody@test.scrosync.dev", "password", "wrong-password"), "X-Forwarded-For", forwardedFor);
    }

    private void assertLimited(String path, java.util.function.IntFunction<String> forwardedFor) throws Exception {
        for (int i = 0; i < LIMIT; i++) assertThat(login(path, forwardedFor.apply(i)).status()).as("try %d", i).isEqualTo(401);
        var blocked = login(path, forwardedFor.apply(LIMIT));
        assertThat(blocked.status()).isEqualTo(429);
        assertThat(blocked.body().get("error").asString()).isEqualTo("RATE_LIMITED");
    }

    @Test
    void encodedLettersCountAsTheSamePath() throws Exception {
        assertLimited("/api/v1/auth/%6Cogin", i -> "203.0.113.1");
        assertThat(login(LOGIN, "203.0.113.1").status()).isEqualTo(429);
        assertThat(login("/%61pi/v1/auth/login", "203.0.113.1").status()).isEqualTo(429);
        assertThat(login(LOGIN, "203.0.113.2").status()).as("another client").isEqualTo(401);
    }

    @Test
    void addressesTheClientMadeUpAreIgnored() throws Exception {
        // One private proxy (bundled Caddy, a private load balancer), then a proxy in front of Caddy.
        assertLimited(LOGIN, i -> "9.9.9." + i + ", 203.0.113.10");
        assertThat(login(LOGIN, "8.8.8.8, 203.0.113.10, 172.18.0.1").status()).isEqualTo(429);
        assertThat(login(LOGIN, "8.8.8.8, 203.0.113.11, 172.18.0.1").status()).as("another client").isEqualTo(401);
        // What is not an address at all shares one bucket.
        assertLimited(LOGIN, i -> "made-up-" + i);
    }

    @Test
    void publicProxiesAreSkippedOnlyWhenListed() throws Exception {
        assertLimited(LOGIN, i -> "203.0.113.20, 198.51.100." + i);
        assertThat(login(LOGIN, "203.0.113.20, 2001:db8:ffff::1").status()).isEqualTo(429);
        assertThat(login(LOGIN, "203.0.113.20, 192.0.2.7").status()).isEqualTo(429);
        assertThat(login(LOGIN, "203.0.113.21, 198.51.100.1").status()).as("another client").isEqualTo(401);
        assertThat(login(LOGIN, "203.0.113.20, 192.0.2.8").status()).as("not listed, so it is the client").isEqualTo(401);
    }

    @Test
    void oneIpv6NetworkIsOneClient() throws Exception {
        assertLimited(LOGIN, i -> "2001:db8:1:1:" + i + "::1");
        assertThat(login(LOGIN, "2001:db8:1:2::1").status()).as("the next /64").isEqualTo(401);
        assertLimited(LOGIN, i -> "::ffff:203.0.113.30");
        assertThat(login(LOGIN, "203.0.113.30").status()).isEqualTo(429);
    }

    @Test
    void passwordTriesOnAccountDeletionAreLimited() throws Exception {
        String access = call("POST", "/api/v1/auth/register", null, Map.of("email", email(), "password", PASSWORD), "X-Forwarded-For", "203.0.113.40")
                .body().get("accessToken").asString();
        for (int i = 0; i < LIMIT; i++) {
            assertThat(call("DELETE", "/api/v1/account", access, Map.of("password", "wrong-password"), "X-Forwarded-For", "203.0.113.40").status()).isEqualTo(401);
        }
        assertThat(call("DELETE", "/api/v1/%61ccount", access, Map.of("password", PASSWORD), "X-Forwarded-For", "203.0.113.40").status()).isEqualTo(429);
        assertThat(call("GET", "/api/v1/account", access, null, "X-Forwarded-For", "203.0.113.40").status()).isEqualTo(200);
    }

    @Test
    void sameSiteRequestsNeedNoCorsEntryOnAnyPort() throws Exception {
        // What the bundled Caddy sends when it is published on another port than 443.
        for (var expected : Map.of("https://localhost:" + port, 401, "https://app.example.com", 401, "https://evil.example.com", 403).entrySet()) {
            var r = http(LOGIN, BodyPublishers.ofString("{\"email\":\"nobody@test.scrosync.dev\",\"password\":\"wrong-password\"}"),
                    "X-Forwarded-For", "203.0.113.50", "X-Forwarded-Proto", "https", "X-Forwarded-Host", "localhost:" + port, "Origin", expected.getKey());
            assertThat(r.statusCode()).as(expected.getKey()).isEqualTo(expected.getValue());
            assertThat(r.headers().firstValue("Access-Control-Allow-Origin").orElse("")).isEqualTo(expected.getKey().contains("app.") ? expected.getKey() : "");
        }
    }

    @Test
    void bodiesThatAreTooLargeAreRefused() throws Exception {
        // Chunked, so no length is announced: the server has to count.
        byte[] login = "{\"email\":\"%s\",\"password\":\"x\"}".formatted("a".repeat(1_500_000)).getBytes(StandardCharsets.UTF_8);
        for (String path : new String[] {LOGIN, "/api/v1/auth/%6Cogin", "/api/v1/scrobble/start", "/api/v1/billing/webhook/dodo"}) {
            var r = http(path, BodyPublishers.ofInputStream(() -> new ByteArrayInputStream(login)), "X-Forwarded-For", "203.0.113.60");
            assertThat(r.statusCode()).as(path).isEqualTo(413);
            assertThat(json.readTree(r.body()).get("error").asString()).isEqualTo("PAYLOAD_TOO_LARGE");
        }

        assertThat(announce("/api/v1/auth/login", 2_000_000)).startsWith("HTTP/1.1 413");
        assertThat(announce("/api/v1/sync/push", 20_000_000)).startsWith("HTTP/1.1 413");
        assertThat(announce("/api/v1/integrations/webhook/plex/token", 20_000_000)).startsWith("HTTP/1.1 413");
    }

    @Test
    void theLargestRealBodiesStillPass() throws Exception {
        String access = call("POST", "/api/v1/auth/register", null, Map.of("email", email(), "password", PASSWORD), "X-Forwarded-For", "203.0.113.70")
                .body().get("accessToken").asString();
        // A Strict E2EE push carries whole lists as sealed payloads: far above the limit for signed-out requests.
        var event = Map.of("clientEventId", "e1", "watchedAt", "2026-01-01T00:00:00Z", "updatedAt", "2026-01-01T00:00:00Z",
                "encryptedPayload", java.util.Base64.getEncoder().encodeToString(new byte[9_000_000]));
        byte[] push = json.writeValueAsBytes(Map.of("deviceId", "d", "watchEvents", java.util.List.of(event)));
        assertThat(push.length).isGreaterThan(12_000_000);
        var sent = http("/api/v1/sync/push", BodyPublishers.ofInputStream(() -> new ByteArrayInputStream(push)), "Authorization", "Bearer " + access);
        assertThat(sent.statusCode()).as(sent.body()).isEqualTo(200);

        String token = integrationToken(access, "WEBHOOK_PLEX");
        String part = "--b\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n{\"event\":\"library.new\"}\r\n";
        var webhook = new StringBuilder(part);
        for (int i = 0; i < 9; i++) {
            webhook.append("--b\r\nContent-Disposition: form-data; name=\"thumb").append(i).append("\"; filename=\"thumb.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n")
                    .append("x".repeat(1_000_000)).append("\r\n");
        }
        var plex = http("/api/v1/integrations/webhook/plex/" + token, BodyPublishers.ofString(webhook + "--b--\r\n"), "Content-Type", "multipart/form-data; boundary=b");
        assertThat(plex.statusCode()).as(plex.body()).isEqualTo(200);
    }

    private java.net.http.HttpResponse<String> http(String path, HttpRequest.BodyPublisher body, String... headers) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).POST(body).headers(headers);
        if (request.build().headers().firstValue("Content-Type").isEmpty()) request.header("Content-Type", "application/json");
        return HttpClient.newHttpClient().send(request.build(), BodyHandlers.ofString());
    }

    /** Announces a body of this size without sending it and returns the status line. */
    private String announce(String path, long length) throws Exception {
        try (var socket = new Socket("localhost", port)) {
            socket.setSoTimeout(5_000);
            socket.getOutputStream().write(("POST " + path + " HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 203.0.113.61\r\nContent-Type: application/json\r\nContent-Length: "
                    + length + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            return new java.io.BufferedReader(new java.io.InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII)).readLine();
        }
    }
}
