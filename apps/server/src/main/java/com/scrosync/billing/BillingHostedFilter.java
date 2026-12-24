package com.scrosync.billing;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Billing endpoints exist only on hosted deployments; self-hosted servers return 404 for the whole surface. */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 4)
class BillingHostedFilter extends OncePerRequestFilter {

    private final BillingSettings settings;

    BillingHostedFilter(BillingSettings settings) {
        this.settings = settings;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String path = request.getServletPath();
        if (settings.hosted() || !(path.equals("/api/v1/billing") || path.startsWith("/api/v1/billing/"))) {
            chain.doFilter(request, response);
            return;
        }
        response.setStatus(404);
        response.setContentType("application/json");
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write("{\"error\":\"NOT_FOUND\"}");
    }
}
