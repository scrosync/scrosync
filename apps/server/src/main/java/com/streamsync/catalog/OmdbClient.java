package com.streamsync.catalog;

import java.time.Duration;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.JsonNode;

/**
 * OMDb by IMDb id: IMDb, Rotten Tomatoes and Metacritic scores plus awards. A public metadata API, not an SVOD.
 * Free keys allow 1000 requests a day, so answers are kept for a day.
 */
@Component
public class OmdbClient {

    private static final Logger log = LoggerFactory.getLogger(OmdbClient.class);
    private static final Duration TTL = Duration.ofHours(24);

    private record Hit(JsonNode body, long at) {}

    private final RestClient http;
    private final String key;
    // shortcut: unbounded per-process cache (one entry per opened title), move to a table if libraries reach tens of thousands
    private final Map<String, Hit> cache = new ConcurrentHashMap<>();

    OmdbClient(@Value("${streamsync.omdb.base-url:https://www.omdbapi.com}") String baseUrl, @Value("${streamsync.omdb.key:}") String key) {
        this.key = key;
        this.http = RestClient.builder().baseUrl(baseUrl).build();
    }

    public boolean enabled() {
        return !key.isBlank();
    }

    /** Empty when no key is set, OMDb does not know the id, or OMDb fails: these extras never break a page. */
    public Optional<JsonNode> byImdbId(String imdbId) {
        if (!enabled() || imdbId == null) return Optional.empty();
        var hit = cache.get(imdbId);
        if (hit != null && hit.at() > System.currentTimeMillis() - TTL.toMillis()) return Optional.ofNullable(hit.body());
        try {
            var body = http.get().uri(b -> b.path("/").queryParam("i", imdbId).queryParam("apikey", key).build()).retrieve().body(JsonNode.class);
            var found = body != null && "True".equals(body.path("Response").asString("")) ? body : null;
            cache.put(imdbId, new Hit(found, System.currentTimeMillis()));
            return Optional.ofNullable(found);
        } catch (RestClientException e) {
            // The key stays out of the log: the message carries the status, not the URL.
            log.warn("OMDb lookup failed for {}: {}", imdbId, e.getClass().getSimpleName());
            return Optional.empty();
        }
    }
}
