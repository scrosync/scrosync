package com.scrosync;

import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.function.BiFunction;

/**
 * Fake Jellyfin, Plex, plex.tv and Stremio endpoints. Routes are "METHOD /path" -> (decoded query, body) -> JSON;
 * every request is recorded so tests can assert what ScroSync sent outward. A handler may block to play a slow service.
 */
final class UpstreamStub {

    record Request(String method, String path, String query, String body, Headers headers) {}

    static final Map<String, BiFunction<String, String, String>> ROUTES = new ConcurrentHashMap<>();
    /** "METHOD /path" -> X-Pagination-Page-Count of its answers. */
    static final Map<String, Integer> PAGES = new ConcurrentHashMap<>();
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
                REQUESTS.add(new Request(exchange.getRequestMethod(), uri.getPath(), query, body, exchange.getRequestHeaders()));
                String route = exchange.getRequestMethod() + " " + uri.getPath();
                var handler = ROUTES.get(route);
                String response = handler == null ? "!404" : Objects.requireNonNullElse(handler.apply(query, body), "{}");
                // "!503" or "!400 {json}" answers with that status; 429 also gets Retry-After: 0.
                int status = 200;
                if (response.startsWith("!")) {
                    status = Integer.parseInt(response.substring(1, 4));
                    response = response.length() > 4 ? response.substring(5) : "{}";
                }
                byte[] bytes = response.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                if (status == 429) exchange.getResponseHeaders().add("Retry-After", "0");
                if (PAGES.containsKey(route)) exchange.getResponseHeaders().add("X-Pagination-Page-Count", PAGES.get(route).toString());
                exchange.sendResponseHeaders(status, bytes.length);
                exchange.getResponseBody().write(bytes);
                exchange.close();
            });
            server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());
            server.start();
            baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
            return baseUrl;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
