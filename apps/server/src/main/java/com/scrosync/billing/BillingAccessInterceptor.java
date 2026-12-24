package com.scrosync.billing;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

/**
 * Hosted-only paywall gate for authenticated APIs. Billing, auth, account management and export stay available
 * so expired users can pay, delete their account or take their data. They can also list and remove tokens and media
 * servers, which hold credentials. Self-hosted servers skip this entirely.
 */
@Component
class BillingAccessInterceptor implements HandlerInterceptor {

    private final BillingSettings settings;
    private final BillingService billing;

    BillingAccessInterceptor(BillingSettings settings, BillingService billing) {
        this.settings = settings;
        this.billing = billing;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {
        if (!settings.hosted() || "OPTIONS".equalsIgnoreCase(request.getMethod())) return true;
        String path = request.getRequestURI();
        if (isExempt(path) || isCleanup(request.getMethod(), path)) return true;
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !(auth.getPrincipal() instanceof Jwt jwt)) return true;
        UUID userId;
        try {
            userId = UUID.fromString(jwt.getSubject());
        } catch (IllegalArgumentException e) {
            return true;
        }
        if (billing.hasAccess(userId)) return true;
        response.setStatus(402);
        response.setContentType("application/json");
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.getWriter().write("{\"error\":\"BILLING_REQUIRED\"}");
        return false;
    }

    private static boolean isExempt(String path) {
        return path.equals("/healthz") || path.equals("/error")
                || starts(path, "/api/v1/auth") || starts(path, "/api/v1/billing")
                || starts(path, "/api/v1/account") || starts(path, "/api/v1/export")
                || starts(path, "/api/v1/integrations/webhook")
                || path.startsWith("/stremio/") || starts(path, "/api/v1/scrobble");
    }

    private static boolean isCleanup(String method, String path) {
        return (method.equals("GET") || method.equals("DELETE"))
                && (starts(path, "/api/v1/tokens") || starts(path, "/api/v1/integrations/servers"));
    }

    private static boolean starts(String path, String prefix) {
        return path.equals(prefix) || path.startsWith(prefix + "/");
    }
}
