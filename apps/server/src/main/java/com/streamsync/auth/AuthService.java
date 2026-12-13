package com.streamsync.auth;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamsync.ApiException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AuthService {

    static final Duration ACCESS_TTL = Duration.ofMinutes(15);
    static final Duration REFRESH_TTL = Duration.ofDays(30);
    static final Duration REUSE_GRACE = Duration.ofSeconds(30);

    /** refreshToken is null when it travels in the HttpOnly cookie instead (web). */
    public record Session(UUID userId, String accessToken, long expiresIn,
                          @JsonInclude(JsonInclude.Include.NON_NULL) String refreshToken) {}

    private record Credential(UUID id, String passwordHash) {}

    private record StoredRefresh(UUID id, UUID userId, UUID familyId, OffsetDateTime expiresAt, boolean revoked, boolean justRotated) {}

    private final JdbcClient db;
    private final PasswordEncoder passwords;
    private final JwtEncoder jwt;
    /** Checked against for unknown emails so login timing does not reveal which accounts exist. */
    private final String dummyHash;

    AuthService(JdbcClient db, PasswordEncoder passwords, JwtEncoder jwt) {
        this.db = db;
        this.passwords = passwords;
        this.jwt = jwt;
        this.dummyHash = passwords.encode(Tokens.random());
    }

    @Transactional
    public Session register(String email, String password) {
        UUID id = UUID.randomUUID();
        int inserted = db.sql("INSERT INTO users (id, email, password_hash) VALUES (:id, :email, :hash) ON CONFLICT (email) DO NOTHING")
                .param("id", id).param("email", email).param("hash", passwords.encode(password))
                .update();
        if (inserted == 0) throw new ApiException(HttpStatus.CONFLICT, "EMAIL_TAKEN");
        db.sql("INSERT INTO user_sync_state (user_id) VALUES (:id)").param("id", id).update();
        return issue(id, UUID.randomUUID());
    }

    public Session login(String email, String password) {
        var credential = db.sql("SELECT id, password_hash FROM users WHERE email = :email")
                .param("email", email).query(Credential.class).optional();
        boolean ok = passwords.matches(password, credential.map(Credential::passwordHash).orElse(dummyHash));
        if (credential.isEmpty() || !ok) throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS");
        return issue(credential.get().id(), UUID.randomUUID());
    }

    /**
     * Rotates a refresh token. Presenting an already-rotated token means it leaked (or two clients share it):
     * the whole family is revoked, so the attacker's and the victim's copies both die.
     * Exception: within REUSE_GRACE of the rotation, while its successor is unused, the old token gets another
     * successor. A reloaded browser tab cancels the in-flight refresh after the server rotated but before the new
     * cookie landed, and would otherwise sign the user out.
     * noRollbackFor keeps that revocation committed while the 401 propagates.
     */
    @Transactional(noRollbackFor = ApiException.class)
    public Session refresh(String rawToken) {
        // FOR UPDATE serializes concurrent use of one token: the loser sees revoked=true and trips reuse detection.
        var token = db.sql("""
                        SELECT t.id, t.user_id, t.family_id, t.expires_at, t.revoked,
                               coalesce(n.created_at > now() - make_interval(secs => :grace) AND NOT n.revoked, false) AS just_rotated
                        FROM refresh_tokens t LEFT JOIN refresh_tokens n ON n.id = t.replaced_by_id
                        WHERE t.token_hash = :hash FOR UPDATE OF t""")
                .param("hash", Tokens.sha256(rawToken)).param("grace", REUSE_GRACE.toSeconds()).query(StoredRefresh.class).optional()
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_REFRESH_TOKEN"));
        if (token.justRotated() && token.expiresAt().isAfter(OffsetDateTime.now())) return issue(token.userId(), token.familyId());
        if (token.revoked()) {
            db.sql("UPDATE refresh_tokens SET revoked = true WHERE family_id = :family").param("family", token.familyId()).update();
            throw new ApiException(HttpStatus.UNAUTHORIZED, "TOKEN_REUSE_DETECTED");
        }
        if (token.expiresAt().isBefore(OffsetDateTime.now())) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "REFRESH_TOKEN_EXPIRED");
        }
        UUID nextId = UUID.randomUUID();
        db.sql("UPDATE refresh_tokens SET revoked = true, replaced_by_id = :next WHERE id = :id")
                .param("next", nextId).param("id", token.id()).update();
        return issue(token.userId(), token.familyId(), nextId);
    }

    /** Revokes the token's whole family (this device's login). Unknown tokens are ignored. */
    public void logout(String rawToken) {
        db.sql("UPDATE refresh_tokens SET revoked = true WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = :hash)")
                .param("hash", Tokens.sha256(rawToken)).update();
    }

    private Session issue(UUID userId, UUID familyId) {
        return issue(userId, familyId, UUID.randomUUID());
    }

    private Session issue(UUID userId, UUID familyId, UUID tokenId) {
        String refresh = Tokens.random();
        db.sql("INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at) VALUES (:id, :user, :hash, :family, :expires)")
                .param("id", tokenId).param("user", userId).param("hash", Tokens.sha256(refresh))
                .param("family", familyId).param("expires", OffsetDateTime.now().plus(REFRESH_TTL))
                .update();
        Instant now = Instant.now();
        var claims = JwtClaimsSet.builder()
                .issuer("streamsync").subject(userId.toString())
                .issuedAt(now).expiresAt(now.plus(ACCESS_TTL))
                .build();
        String access = jwt.encode(JwtEncoderParameters.from(claims)).getTokenValue();
        return new Session(userId, access, ACCESS_TTL.toSeconds(), refresh);
    }
}
