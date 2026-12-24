package com.scrosync.auth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Small in-memory rate limit for auth endpoints; no request data is logged or persisted. */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
class AuthRateLimitFilter extends OncePerRequestFilter {

    private static final long WINDOW_MS = 60_000;

    private final int limitPerMinute;
    private final Map<String, ArrayDeque<Long>> buckets = new ConcurrentHashMap<>();

    AuthRateLimitFilter(@Value("${scrosync.auth-rate-limit-per-minute:30}") int limitPerMinute) {
        this.limitPerMinute = limitPerMinute;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String path = request.getRequestURI();
        boolean limited = "POST".equalsIgnoreCase(request.getMethod())
                && (path.equals("/api/v1/auth/login") || path.equals("/api/v1/auth/register") || path.equals("/api/v1/auth/refresh")
                    || path.startsWith("/api/v1/auth/password/"));
        if (!limited || limitPerMinute <= 0) {
            chain.doFilter(request, response);
            return;
        }
        if (buckets.size() > 10_000) {
            long cutoff = Instant.now().toEpochMilli() - WINDOW_MS;
            buckets.entrySet().removeIf(e -> {
                synchronized (e.getValue()) {
                    return e.getValue().isEmpty() || e.getValue().peekLast() < cutoff;
                }
            });
        }
        String key = request.getRemoteAddr() + "|" + path;
        ArrayDeque<Long> bucket = buckets.computeIfAbsent(key, k -> new ArrayDeque<>());
        long now = System.currentTimeMillis();
        boolean allowed;
        synchronized (bucket) {
            while (!bucket.isEmpty() && bucket.peekFirst() < now - WINDOW_MS) bucket.pollFirst();
            allowed = bucket.size() < limitPerMinute;
            if (allowed) bucket.addLast(now);
        }
        if (!allowed) {
            response.setStatus(429);
            response.setContentType("application/json");
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.setHeader("Retry-After", "60");
            response.getWriter().write("{\"error\":\"RATE_LIMITED\"}");
            return;
        }
        chain.doFilter(request, response);
    }
}
