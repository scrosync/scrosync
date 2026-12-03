package com.streamsync.auth;

import com.streamsync.ApiException;
import com.streamsync.auth.IntegrationTokenService.CreatedToken;
import com.streamsync.auth.IntegrationTokenService.Scope;
import com.streamsync.auth.IntegrationTokenService.TokenInfo;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/tokens")
class TokenController {

    record CreateRequest(@NotNull Scope scope, @Size(max = 100) String label) {}

    private final IntegrationTokenService tokens;

    TokenController(IntegrationTokenService tokens) {
        this.tokens = tokens;
    }

    @GetMapping
    List<TokenInfo> list(@AuthenticationPrincipal Jwt jwt) {
        return tokens.list(UUID.fromString(jwt.getSubject()));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    CreatedToken create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody CreateRequest r) {
        return tokens.create(UUID.fromString(jwt.getSubject()), r.scope(), r.label());
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void revoke(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        if (!tokens.revoke(UUID.fromString(jwt.getSubject()), id)) throw new ApiException(HttpStatus.NOT_FOUND, "TOKEN_NOT_FOUND");
    }
}
