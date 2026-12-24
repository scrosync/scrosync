package com.scrosync;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Runtime role split (native-image safe: conditions are evaluated at build time, so this checks per request).
 * ALL = single process; CORE = auth/sync/account API; WORKER = connectors/webhooks/scrobble/Stremio.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 5)
class RoleRouteFilter extends OncePerRequestFilter {

    private static final List<String> CORE_PREFIXES = List.of(
            "/api/v1/auth", "/api/v1/account", "/api/v1/tokens", "/api/v1/sync", "/api/v1/library",
            "/api/v1/catalog", "/api/v1/metadata", "/api/v1/export", "/api/v1/billing", "/api/v1/providers");
    private static final List<String> WORKER_PREFIXES = List.of(
            "/api/v1/integrations", "/api/v1/scrobble", "/stremio");

    private final String role;

    RoleRouteFilter(@Value("${scrosync.role:ALL}") String role) {
        this.role = role == null ? "ALL" : role.trim().toUpperCase(Locale.ROOT);
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        if ("ALL".equals(role)) {
            chain.doFilter(request, response);
            return;
        }
        String path = request.getRequestURI();
        if (path.startsWith("/healthz") || path.equals("/error")) {
            chain.doFilter(request, response);
            return;
        }
        boolean allowed = "CORE".equals(role) ? matches(CORE_PREFIXES, path) : "WORKER".equals(role) && matches(WORKER_PREFIXES, path);
        if (!allowed) {
            response.setStatus(404);
            response.setContentType("application/json");
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.getWriter().write("{\"error\":\"NOT_FOUND\"}");
            return;
        }
        chain.doFilter(request, response);
    }

    private static boolean matches(List<String> prefixes, String path) {
        for (String prefix : prefixes) {
            if (path.equals(prefix) || path.startsWith(prefix + "/")) return true;
        }
        return false;
    }
}
