package com.streamsync.integrations;

import com.streamsync.ApiException;
import com.streamsync.auth.IntegrationTokenService;
import com.streamsync.auth.IntegrationTokenService.Scope;
import com.streamsync.integrations.KeyResolver.Ids;
import com.streamsync.sync.CanonicalKeys;
import com.streamsync.sync.ScrobbleService;
import com.streamsync.sync.ScrobbleService.Action;
import com.streamsync.sync.ScrobbleService.Result;
import com.streamsync.sync.ScrobbleService.Scrobble;
import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Generic scrobbling for mpv, Kodi and scripts: Authorization: Bearer <SCROBBLE_API token or access token>.
 * Identify the item by canonicalKey, by ids (episodes: the SHOW's ids plus season/episode), or by title as a last resort.
 */
@RestController
@RequestMapping("/api/v1/scrobble")
class ScrobbleController {

    record Body(@Size(max = 128) String canonicalKey,
                @Pattern(regexp = "movie|episode") String type,
                Integer tmdbId,
                @Size(max = 16) String imdbId,
                Integer tvdbId,
                Integer season,
                Integer episode,
                @DecimalMin("0") @DecimalMax("100") Double progress,
                @Size(max = 32) @Pattern(regexp = "[a-z0-9_-]+") String source,
                @Size(max = 300) String title) {}

    private final IntegrationTokenService tokens;
    private final JwtDecoder jwt;
    private final KeyResolver resolver;
    private final ScrobbleService scrobbles;

    ScrobbleController(IntegrationTokenService tokens, JwtDecoder jwt, KeyResolver resolver, ScrobbleService scrobbles) {
        this.tokens = tokens;
        this.jwt = jwt;
        this.resolver = resolver;
        this.scrobbles = scrobbles;
    }

    @PostMapping("/{action:start|pause|stop}")
    Result scrobble(@PathVariable String action, @RequestHeader(value = "Authorization", required = false) String authorization,
                    @Valid @RequestBody Body b) {
        UUID user = authenticate(authorization);
        String key = b.canonicalKey() != null
                ? Optional.ofNullable(CanonicalKeys.parse(b.canonicalKey())).map(p -> b.canonicalKey())
                        .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "INVALID_CANONICAL_KEY"))
                : resolver.resolve(new Ids(b.type() == null ? "movie" : b.type(), b.tmdbId(), b.imdbId(), b.tvdbId(), b.season(), b.episode(), false, b.title()))
                        .orElseThrow(() -> new ApiException(HttpStatus.UNPROCESSABLE_CONTENT, "UNRESOLVED"));
        var act = Action.valueOf(action.toUpperCase());
        return scrobbles.scrobble(user, Scrobble.live(b.source() == null ? "api" : b.source(), key, act, b.progress(), b.title()));
    }

    private UUID authenticate(String header) {
        if (header == null || !header.startsWith("Bearer ")) throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED");
        String raw = header.substring(7).trim();
        return tokens.resolve(raw, Scope.SCROBBLE_API).or(() -> {
            try {
                return Optional.of(UUID.fromString(jwt.decode(raw).getSubject()));
            } catch (JwtException | IllegalArgumentException e) {
                return Optional.empty();
            }
        }).orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED"));
    }
}
