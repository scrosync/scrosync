package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Real HTTP against a random port and a Testcontainers Postgres shared by all test classes. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        // The suite creates many accounts from one test IP in a few seconds.
        "scrosync.auth-rate-limit-per-minute=1000",
        // The suite runs as hosted, but its fake media servers are on localhost, which hosted refuses (see HostedAddressTest).
        "scrosync.integrations.block-private-addresses=false"})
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
    static void upstream(DynamicPropertyRegistry registry) {
        registry.add("scrosync.master-key", () -> "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=");
        registry.add("scrosync.kms.provider", () -> "LOCAL");
        registry.add("scrosync.stremio.api-url", () -> UpstreamStub.baseUrl() + "/stremio-api");
        registry.add("scrosync.stremio.link-url", () -> UpstreamStub.baseUrl() + "/stremio-link");
        registry.add("scrosync.stremio.cinemeta-url", () -> UpstreamStub.baseUrl() + "/cinemeta");
        registry.add("scrosync.plex.tv-url", () -> UpstreamStub.baseUrl() + "/plextv");
        registry.add("scrosync.trakt.url", () -> UpstreamStub.baseUrl() + "/trakt");
        registry.add("scrosync.trakt.client-id", () -> "trakt-client");
        registry.add("scrosync.trakt.client-secret", () -> "trakt-secret");
        registry.add("scrosync.simkl.url", () -> UpstreamStub.baseUrl() + "/simkl");
        registry.add("scrosync.simkl.client-id", () -> "simkl-client");
        registry.add("scrosync.anilist.url", () -> UpstreamStub.baseUrl() + "/anilist");
        registry.add("scrosync.anilist.client-id", () -> "anilist-client");
        registry.add("scrosync.hosted", () -> "true");
        registry.add("scrosync.app-url", () -> "http://localhost:8080");
        registry.add("scrosync.billing.trial-days", () -> "7");
        registry.add("scrosync.billing.dodo.api-key", () -> "test-dodo-key");
        registry.add("scrosync.billing.dodo.webhook-key", () -> BillingWebhookKey.VALUE);
        registry.add("scrosync.billing.dodo.base-url", () -> UpstreamStub.baseUrl() + "/dodo");
        registry.add("scrosync.billing.dodo.product-monthly", () -> "pdt_monthly");
        registry.add("scrosync.billing.dodo.product-annual", () -> "pdt_annual");
        registry.add("scrosync.billing.dodo.product-lifetime", () -> "pdt_lifetime");
        registry.add("scrosync.billing.iapkit.base-url", () -> UpstreamStub.baseUrl() + "/iapkit");
        registry.add("scrosync.billing.iapkit.secret-key", () -> "openiap-kit_sk_test");
        registry.add("scrosync.billing.iapkit.webhook-secret", () -> BillingWebhookKey.IAPKIT_SECRET);
        registry.add("scrosync.billing.iapkit.product-monthly", () -> "dev.scrosync.hosted.monthly");
        registry.add("scrosync.billing.iapkit.product-lifetime", () -> "dev.scrosync.hosted.lifetime");
        registry.add("scrosync.billing.iapkit.accept-sandbox", () -> "true");
        // Disable the periodic connector worker during unit/integration tests.
        registry.add("scrosync.integrations.sync-interval-ms", () -> "3600000");
        registry.add("scrosync.integrations.sync-initial-delay-ms", () -> "3600000");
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

    /** How many SQL statements the server runs during the action. */
    static long queries(Callable<?> action) throws Exception {
        var log = (Logger) LoggerFactory.getLogger(JdbcTemplate.class);
        var seen = new ListAppender<ILoggingEvent>();
        seen.start();
        log.addAppender(seen);
        log.setLevel(Level.DEBUG);
        try {
            action.call();
        } finally {
            log.setLevel(null);
            log.detachAppender(seen);
        }
        return seen.list.stream().filter(e -> e.getFormattedMessage().startsWith("Executing prepared SQL statement")).count();
    }

    UUID userId(String access) throws Exception {
        return UUID.fromString(call("GET", "/api/v1/account", access, null).body().get("id").asString());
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
        return UUID.randomUUID() + "@test.scrosync.dev";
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

    /** What the app sends for "unwatch": every play of the title removed, the title pinned unwatched. */
    void unwatch(String access, String... keys) throws Exception {
        String now = Instant.now().toString();
        List<Map<String, Object>> events = new ArrayList<>(), states = new ArrayList<>();
        for (String key : keys) {
            for (JsonNode e : pullAll(access).get("watchEvents")) {
                if (!key.equals(e.get("canonicalKey").asString())) continue;
                var gone = new HashMap<String, Object>(Map.of("deleted", true, "updatedAt", now));
                for (String f : List.of("clientEventId", "canonicalKey", "provider", "status", "watchedAt", "timestampPrecision")) gone.put(f, e.get(f).asString());
                events.add(gone);
            }
            states.add(Map.of("canonicalKey", key, "playCount", 0, "maxProgressPct", 0, "manualOverrideAt", now, "updatedAt", now));
        }
        push(access, Map.of("deviceId", "phone", "watchEvents", events, "mediaStates", states));
    }

    void cacheMetadata(String access, Map<String, ?> body) throws Exception {
        var r = call("POST", "/api/v1/metadata/cache", access, body);
        assertThat(r.status()).as(String.valueOf(r.body())).isEqualTo(204);
    }

    /** Seeds the public metadata cache that clients normally sync (Game of Thrones, Soon Show, The Matrix). */
    void seedMetadata(String access) throws Exception {
        String soon = java.time.LocalDate.now().plusDays(3).toString();
        cacheMetadata(access, metadata(1399, "tv", "Game of Thrones", "tt0944947", 121361, "/got.jpg", 60, "2011-04-17",
                List.of("Drama"), List.of(
                        episode(0, 1, "Special", "2010-12-05"),
                        episode(1, 1, "Winter Is Coming", "2011-04-17"),
                        episode(1, 2, "The Kingsroad", "2011-04-24"),
                        episode(1, 3, "Lord Snow", "2011-05-01"),
                        episode(2, 1, "The North Remembers", "2012-04-01"),
                        episode(2, 2, "The Night Lands", "2012-04-08"),
                        episode(2, 3, "Future", "2099-01-01")),
                episode(2, 3, "Future", "2099-01-01")));
        cacheMetadata(access, metadata(1400, "tv", "Soon Show", "tt1400000", null, "/soon.jpg", 30, "2020-01-01", List.of(),
                List.of(episode(1, 1, "Pilot", "2020-01-01"), episode(1, 2, "Soon", soon)), null));
        cacheMetadata(access, metadata(603, "movie", "The Matrix", "tt0133093", null, "/matrix.jpg", 136, "1999-03-30",
                List.of("Science Fiction"), List.of(), null));
    }

    static Map<String, Object> metadata(int tmdbId, String type, String title, String imdbId, Integer tvdbId, String poster,
                                        Integer runtime, String release, List<String> genres, List<Map<String, Object>> episodes,
                                        Map<String, Object> nextEpisode) {
        var m = new java.util.LinkedHashMap<String, Object>();
        m.put("tmdbId", tmdbId);
        m.put("mediaType", type);
        if (title != null) m.put("title", title);
        if (imdbId != null) m.put("imdbId", imdbId);
        if (tvdbId != null) m.put("tvdbId", tvdbId);
        if (poster != null) m.put("posterPath", poster);
        if (runtime != null) m.put("runtimeMins", runtime);
        if (release != null) m.put("releaseDate", release);
        m.put("genres", genres);
        m.put("episodes", episodes);
        if (nextEpisode != null) m.put("nextEpisode", nextEpisode);
        return m;
    }

    static Map<String, Object> episode(int season, int episode, String name, String airDate) {
        var e = new java.util.LinkedHashMap<String, Object>();
        e.put("season", season);
        e.put("episode", episode);
        e.put("name", name);
        e.put("airDate", airDate);
        return e;
    }
}
