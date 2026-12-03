package com.streamsync.catalog;

import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;

/** TMDB v3 API with a v4 read-access token. TMDB is a public metadata API, not an SVOD (invariant 1 allows it). */
@Component
public class TmdbClient {

    private final RestClient http;
    private final boolean enabled;

    TmdbClient(@Value("${streamsync.tmdb.base-url:https://api.themoviedb.org/3}") String baseUrl,
               @Value("${streamsync.tmdb.token:}") String token) {
        this.enabled = !token.isBlank();
        this.http = RestClient.builder().baseUrl(baseUrl).defaultHeader("Authorization", "Bearer " + token).build();
    }

    public boolean enabled() {
        return enabled;
    }

    public JsonNode get(String path, Map<String, String> query) {
        return http.get().uri(b -> {
            b.path(path);
            query.forEach(b::queryParam);
            return b.build();
        }).retrieve().body(JsonNode.class);
    }

    static String text(JsonNode node, String field) {
        if (node == null || !node.hasNonNull(field)) return null;
        String s = node.get(field).asString();
        return s.isEmpty() ? null : s;
    }

    static Integer integer(JsonNode node, String field) {
        return node != null && node.hasNonNull(field) && node.get(field).isNumber() ? node.get(field).asInt() : null;
    }
}
