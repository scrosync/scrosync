package com.streamsync;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BiFunction;

/**
 * Fake Jellyfin, Plex, plex.tv and Stremio endpoints. Routes are "METHOD /path" -> (decoded query, body) -> JSON;
 * every request is recorded so tests can assert what StreamSync sent outward.
 */
final class UpstreamStub {

    record Request(String method, String path, String query, String body) {}

    static final Map<String, BiFunction<String, String, String>> ROUTES = new ConcurrentHashMap<>();
    static final List<Request> REQUESTS = new CopyOnWriteArrayList<>();

    private static String baseUrl;

    private UpstreamStub() {}

    static void route(String methodAndPath, String json) {
        ROUTES.put(methodAndPath, (q, b) -> json);
    }

    static List<Request> sent(String method, String path) {
        return REQUESTS.stream().filter(r -> r.method().equals(method) && r.path().equals(path)).toList();
    }

    static synchronized String baseUrl() {
        if (baseUrl != null) return baseUrl;
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                var uri = exchange.getRequestURI();
                String query = uri.getRawQuery() == null ? "" : URLDecoder.decode(uri.getRawQuery(), StandardCharsets.UTF_8);
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                REQUESTS.add(new Request(exchange.getRequestMethod(), uri.getPath(), query, body));
                var handler = ROUTES.get(exchange.getRequestMethod() + " " + uri.getPath());
                String response = handler == null ? null : handler.apply(query, body);
                // A reply of "!429" answers Too Many Requests with Retry-After: 0.
                boolean limited = "!429".equals(response);
                byte[] bytes = (response == null || limited ? "{}" : response).getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                if (limited) exchange.getResponseHeaders().add("Retry-After", "0");
                exchange.sendResponseHeaders(limited ? 429 : handler == null ? 404 : 200, bytes.length);
                exchange.getResponseBody().write(bytes);
                exchange.close();
            });
            server.start();
            baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
            return baseUrl;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
