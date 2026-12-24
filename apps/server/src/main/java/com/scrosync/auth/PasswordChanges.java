package com.scrosync.auth;

import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Component;

/**
 * Refuses access tokens issued before the user's last password reset. Tokens live 15 minutes, so only recent resets
 * matter: that short list is read at most once a second, instead of one query per request.
 */
@Component
class PasswordChanges implements OAuth2TokenValidator<Jwt> {

    /** Access token claim: password_changed_at in microseconds, missing when the password was never reset. */
    static final String CLAIM = "pwd";
    static final String MICROS = "coalesce((extract(epoch FROM password_changed_at) * 1000000)::bigint, 0)";

    private static final long MAX_AGE_NANOS = 1_000_000_000;

    private record Change(UUID user, long micros) {}

    private record Recent(Map<UUID, Long> changes, long readAt) {}

    private final JdbcClient db;
    private volatile Recent recent;

    PasswordChanges(JdbcClient db) {
        this.db = db;
    }

    @Override
    public OAuth2TokenValidatorResult validate(Jwt token) {
        Recent known = recent;
        // No lock: a few requests may read the list together, but none waits for another one's connection.
        if (known == null || System.nanoTime() - known.readAt() > MAX_AGE_NANOS) recent = known = read();
        long issuedUnder = token.getClaim(CLAIM) instanceof Number n ? n.longValue() : 0;
        return issuedUnder < known.changes().getOrDefault(UUID.fromString(token.getSubject()), 0L)
                ? OAuth2TokenValidatorResult.failure(new OAuth2Error("invalid_token", "The password was changed", null))
                : OAuth2TokenValidatorResult.success();
    }

    /** Call after a reset is committed, so this process refuses old tokens at once. */
    void forget() {
        recent = null;
    }

    private Recent read() {
        long now = System.nanoTime();
        return new Recent(db.sql("SELECT id, " + MICROS + " AS micros FROM users WHERE password_changed_at > now() - interval '1 hour'")
                .query((rs, row) -> new Change(rs.getObject("id", UUID.class), rs.getLong("micros")))
                .list().stream().collect(Collectors.toMap(Change::user, Change::micros)), now);
    }
}
