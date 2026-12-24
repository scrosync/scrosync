package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.auth.IntegrationTokenService;
import com.scrosync.auth.IntegrationTokenService.Scope;
import com.scrosync.integrations.Webhooks.Hook;
import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Scrobble;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * POST /api/v1/integrations/webhook/{jellyfin|plex|emby}/{token}[?user=<media-server user name or id>].
 * The token in the path is a scoped integration token: it authorizes exactly one webhook kind and nothing else.
 */
@RestController
@RequestMapping("/api/v1/integrations/webhook")
class WebhookController {

    private final IntegrationTokenService tokens;
    private final KeyResolver resolver;
    private final ScrobbleService scrobbles;
    private final JsonMapper json;

    WebhookController(IntegrationTokenService tokens, KeyResolver resolver, ScrobbleService scrobbles, JsonMapper json) {
        this.tokens = tokens;
        this.resolver = resolver;
        this.scrobbles = scrobbles;
        this.json = json;
    }

    @PostMapping("/{kind}/{token}")
    Map<String, Object> receive(@PathVariable String kind, @PathVariable String token, @RequestParam(required = false) String user,
                                HttpServletRequest request) throws IOException {
        Scope scope = switch (kind) {
            case "jellyfin" -> Scope.WEBHOOK_JELLYFIN;
            case "plex" -> Scope.WEBHOOK_PLEX;
            case "emby" -> Scope.WEBHOOK_EMBY;
            default -> throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
        };
        UUID owner = tokens.resolve(token, scope).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND"));
        JsonNode body = read(request);
        Optional<Hook> parsed = switch (kind) {
            case "jellyfin" -> Webhooks.jellyfin(body);
            case "plex" -> Webhooks.plex(body);
            default -> Webhooks.emby(body);
        };
        if (parsed.isEmpty()) return Map.of("status", "IGNORED_EVENT");
        Hook hook = parsed.get();
        // A shared media server reports every household member; only the configured account counts.
        if (user != null && hook.users().stream().noneMatch(user::equalsIgnoreCase)) return Map.of("status", "IGNORED_USER");
        if (scrobbles.ignores(owner)) return Map.of("status", "IGNORED_E2EE");
        var key = resolver.resolve(owner, hook.ids());
        if (key.isEmpty()) return Map.of("status", "UNRESOLVED");
        var result = hook.rate()
                ? scrobbles.rate(owner, key.get(), hook.rating())
                : scrobbles.scrobble(owner, Scrobble.live(hook.source(), key.get(), hook.action(), hook.progressPct(), hook.ids().title()));
        return Map.of("status", result.status(), "canonicalKey", result.canonicalKey());
    }

    /** Plex posts multipart with a "payload" part (plus a thumbnail); Emby may post multipart "data"; the rest post JSON. */
    private JsonNode read(HttpServletRequest request) throws IOException {
        String type = request.getContentType() == null ? "" : request.getContentType().toLowerCase();
        String text = type.startsWith("multipart/") || type.startsWith("application/x-www-form-urlencoded")
                ? Optional.ofNullable(request.getParameter("payload")).orElse(request.getParameter("data"))
                : new String(request.getInputStream().readNBytes(1 << 20), StandardCharsets.UTF_8);
        if (text == null || text.isBlank()) throw new ApiException(HttpStatus.BAD_REQUEST, "EMPTY_PAYLOAD");
        try {
            return json.readTree(text);
        } catch (JacksonException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PAYLOAD");
        }
    }
}
