package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import com.scrosync.auth.AuthService;
import com.scrosync.auth.IntegrationTokenService;
import com.scrosync.auth.IntegrationTokenService.Scope;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;

class AuthFlowTest extends ApiTest {

    @Autowired
    IntegrationTokenService tokens;

    @Autowired
    AuthService auth;

    @Autowired
    JwtEncoder jwt;

    Res refresh(String refreshToken) throws Exception {
        return call("POST", "/api/v1/auth/refresh", null, Map.of("refreshToken", refreshToken));
    }

    @Test
    void replayedRefreshTokenRevokesTheWholeFamily() throws Exception {
        String email = email();
        var session = register(email);
        String first = session.get("refreshToken").asString();

        var rotated = refresh(first);
        assertThat(rotated.status()).isEqualTo(200);
        String second = rotated.body().get("refreshToken").asString();
        assertThat(second).isNotEqualTo(first);

        // A reloaded tab may lose the rotated cookie: right after rotation the old token still gets a successor.
        assertThat(refresh(first).status()).isEqualTo(200);

        db.sql("UPDATE refresh_tokens SET created_at = created_at - interval '1 minute' WHERE user_id = :u")
                .param("u", UUID.fromString(session.get("userId").asString())).update();
        var replay = refresh(first);
        assertThat(replay.status()).isEqualTo(401);
        assertThat(replay.body().get("error").asString()).isEqualTo("TOKEN_REUSE_DETECTED");

        // The legitimate holder's newer token died with the family.
        assertThat(refresh(second).status()).isEqualTo(401);
        UUID user = UUID.fromString(session.get("userId").asString());
        assertThat(db.sql("SELECT bool_and(revoked) FROM refresh_tokens WHERE user_id = :u").param("u", user).query(Boolean.class).single()).isTrue();

        // A fresh login starts a new family that works.
        var login = call("POST", "/api/v1/auth/login", null, Map.of("email", email, "password", PASSWORD));
        assertThat(login.status()).isEqualTo(200);
        assertThat(refresh(login.body().get("refreshToken").asString()).status()).isEqualTo(200);
    }

    @Test
    void anExpiredAccessTokenStopsNeitherRefreshNorSignOut() throws Exception {
        var session = register(email());
        var claims = JwtClaimsSet.builder().issuer("scrosync").subject(session.get("userId").asString())
                .issuedAt(Instant.now().minusSeconds(1200)).expiresAt(Instant.now().minusSeconds(300)).build();
        String expired = jwt.encode(JwtEncoderParameters.from(claims)).getTokenValue();
        assertThat(call("GET", "/api/v1/tokens", expired, null).status()).isEqualTo(401);

        var refreshed = call("POST", "/api/v1/auth/refresh", expired, Map.of("refreshToken", session.get("refreshToken").asString()));
        assertThat(refreshed.status()).isEqualTo(200);
        String next = refreshed.body().get("refreshToken").asString();
        assertThat(call("POST", "/api/v1/auth/logout", expired, Map.of("refreshToken", next)).status()).isEqualTo(204);
        assertThat(refresh(next).status()).isEqualTo(401);
    }

    @Test
    void expiredRefreshTokensArePurged() throws Exception {
        var session = register(email());
        UUID user = UUID.fromString(session.get("userId").asString());
        assertThat(refresh(session.get("refreshToken").asString()).status()).isEqualTo(200);
        db.sql("UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = :u AND revoked").param("u", user).update();

        assertThat(auth.purgeExpired()).isPositive();
        assertThat(db.sql("SELECT count(*) FILTER (WHERE revoked) || '/' || count(*) FROM refresh_tokens WHERE user_id = :u")
                .param("u", user).query(String.class).single()).isEqualTo("0/1");
    }

    @Test
    void webClientsGetTheRefreshTokenOnlyAsAStrictHttpOnlyCookie() throws Exception {
        var r = call("POST", "/api/v1/auth/register", null, Map.of("email", email(), "password", PASSWORD), "X-Client-Type", "web");
        assertThat(r.status()).isEqualTo(201);
        assertThat(r.body().has("refreshToken")).isFalse();
        String setCookie = r.headers().firstValue("Set-Cookie").orElseThrow();
        assertThat(setCookie).startsWith("ss_refresh=").contains("HttpOnly", "Secure", "SameSite=Strict", "Path=/api/v1/auth");

        String cookie = setCookie.substring(0, setCookie.indexOf(';'));
        var refreshed = call("POST", "/api/v1/auth/refresh", null, null, "X-Client-Type", "web", "Cookie", cookie);
        assertThat(refreshed.status()).isEqualTo(200);
        assertThat(refreshed.headers().firstValue("Set-Cookie").orElseThrow()).startsWith("ss_refresh=").isNotEqualTo(setCookie);
    }

    @Test
    void passwordResetIsOffWithoutSmtp() throws Exception {
        var r = call("POST", "/api/v1/auth/password/forgot", null, Map.of("email", email()));
        assertThat(r.status()).isEqualTo(404);
        assertThat(r.body().get("error").asString()).isEqualTo("PASSWORD_RESET_UNAVAILABLE");
    }

    @Test
    void wrongPasswordAndMissingBearerAreRejected() throws Exception {
        String email = email();
        register(email);
        assertThat(call("POST", "/api/v1/auth/login", null, Map.of("email", email, "password", "wrong-password")).status()).isEqualTo(401);
        assertThat(call("POST", "/api/v1/auth/login", null, Map.of("email", email(), "password", PASSWORD)).status()).isEqualTo(401);
        assertThat(call("GET", "/api/v1/tokens", null, null).status()).isEqualTo(401);
        assertThat(call("POST", "/api/v1/auth/register", null, Map.of("email", email, "password", PASSWORD)).status()).isEqualTo(409);
    }

    @Test
    void integrationTokensResolveOnlyForTheirScope() throws Exception {
        var session = register(email());
        String access = session.get("accessToken").asString();
        UUID user = UUID.fromString(session.get("userId").asString());

        var created = call("POST", "/api/v1/tokens", access, Map.of("scope", "STREMIO_ADDON", "label", "Living room TV"));
        assertThat(created.status()).isEqualTo(201);
        String raw = created.body().get("token").asString();

        assertThat(tokens.resolve(raw, Scope.STREMIO_ADDON)).contains(user);
        assertThat(tokens.resolve(raw, Scope.WEBHOOK_PLEX)).isEmpty();
        // Not a login credential, and only its hash is stored.
        assertThat(call("GET", "/api/v1/tokens", raw, null).status()).isEqualTo(401);
        assertThat(db.sql("SELECT count(*) FROM integration_tokens WHERE token_hash = :raw").param("raw", raw).query(Long.class).single()).isZero();

        var listed = call("GET", "/api/v1/tokens", access, null).body();
        assertThat(listed.size()).isEqualTo(1);
        assertThat(listed.get(0).has("token")).isFalse();

        assertThat(call("DELETE", "/api/v1/tokens/" + created.body().get("id").asString(), access, null).status()).isEqualTo(204);
        assertThat(tokens.resolve(raw, Scope.STREMIO_ADDON)).isEmpty();
    }
}
