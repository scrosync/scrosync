package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Real HTTP against a random port and a Testcontainers Postgres shared by all test classes. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(TestcontainersConfig.class)
abstract class ApiTest {

    static final String PASSWORD = "correct horse battery";

    record Res(int status, JsonNode body, HttpHeaders headers) {}

    @Value("${local.server.port}")
    int port;

    @Autowired
    JsonMapper json;

    @Autowired
    JdbcClient db;

    private final HttpClient http = HttpClient.newHttpClient();

    @DynamicPropertySource
    static void tmdb(DynamicPropertyRegistry registry) {
        registry.add("streamsync.tmdb.base-url", TmdbStub::baseUrl);
        registry.add("streamsync.tmdb.token", () -> "test-token");
        registry.add("streamsync.omdb.base-url", TmdbStub::baseUrl);
        registry.add("streamsync.omdb.key", () -> "test-key");
        registry.add("streamsync.master-key", () -> "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=");
        registry.add("streamsync.stremio.api-url", () -> UpstreamStub.baseUrl() + "/stremio-api");
        registry.add("streamsync.stremio.link-url", () -> UpstreamStub.baseUrl() + "/stremio-link");
        registry.add("streamsync.stremio.cinemeta-url", () -> UpstreamStub.baseUrl() + "/cinemeta");
        registry.add("streamsync.plex.tv-url", () -> UpstreamStub.baseUrl() + "/plextv");
        registry.add("streamsync.trakt.url", () -> UpstreamStub.baseUrl() + "/trakt");
        registry.add("streamsync.trakt.client-id", () -> "trakt-client");
        registry.add("streamsync.trakt.client-secret", () -> "trakt-secret");
        registry.add("streamsync.simkl.url", () -> UpstreamStub.baseUrl() + "/simkl");
        registry.add("streamsync.simkl.client-id", () -> "simkl-client");
        registry.add("streamsync.anilist.url", () -> UpstreamStub.baseUrl() + "/anilist");
        registry.add("streamsync.anilist.client-id", () -> "anilist-client");
    }

    /** A non-JSON request (multipart webhooks). */
    Res raw(String method, String path, String contentType, String body) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                .method(method, BodyPublishers.ofString(body)).header("Content-Type", contentType).build();
        var response = http.send(request, BodyHandlers.ofString());
        return new Res(response.statusCode(), json.readTree(response.body().isEmpty() ? "null" : response.body()), response.headers());
    }

    /** Creates a scoped integration token and returns the raw secret. */
    String integrationToken(String access, String scope) throws Exception {
        var r = call("POST", "/api/v1/tokens", access, Map.of("scope", scope, "label", "test"));
        assertThat(r.status()).isEqualTo(201);
        return r.body().get("token").asString();
    }

    JsonNode state(String access, String key) throws Exception {
        for (var s : pullAll(access).get("mediaStates")) if (s.get("canonicalKey").asString().equals(key)) return s;
        return null;
    }

    /** headers: name/value pairs. */
    Res call(String method, String path, String bearer, Object body, String... headers) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                .method(method, body == null ? BodyPublishers.noBody() : BodyPublishers.ofString(json.writeValueAsString(body)))
                .header("Content-Type", "application/json");
        if (bearer != null) request.header("Authorization", "Bearer " + bearer);
        if (headers.length > 0) request.headers(headers);
        var response = http.send(request.build(), BodyHandlers.ofString());
        String text = response.body().isEmpty() ? "null" : response.body();
        return new Res(response.statusCode(), json.readTree(text), response.headers());
    }

    static String email() {
        return UUID.randomUUID() + "@test.streamsync.dev";
    }

    JsonNode register(String email) throws Exception {
        var r = call("POST", "/api/v1/auth/register", null, Map.of("email", email, "password", PASSWORD));
        assertThat(r.status()).isEqualTo(201);
        return r.body();
    }

    /** Registers a fresh user and returns its access token. */
    String accessToken() throws Exception {
        return register(email()).get("accessToken").asString();
    }

    Res push(String access, Map<String, ?> body) throws Exception {
        var r = call("POST", "/api/v1/sync/push", access, body);
        assertThat(r.status()).as(r.body().toString()).isEqualTo(200);
        return r;
    }

    JsonNode pullAll(String access) throws Exception {
        var r = call("GET", "/api/v1/sync/pull?sinceRev=0&limit=1000", access, null);
        assertThat(r.status()).isEqualTo(200);
        return r.body();
    }
}
