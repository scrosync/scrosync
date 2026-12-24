package com.scrosync.auth;

import com.scrosync.ApiException;
import com.scrosync.billing.BillingService;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Revocable tokens for Stremio manifest URLs, media-server webhooks and scrobblers.
 * Each is valid for exactly one scope, so a leaked addon URL never unlocks webhooks or account login.
 */
@Service
public class IntegrationTokenService {

    public enum Scope { STREMIO_ADDON, WEBHOOK_JELLYFIN, WEBHOOK_PLEX, WEBHOOK_EMBY, SCROBBLE_API }

    public record TokenInfo(UUID id, String scope, String label, boolean revoked,
                            OffsetDateTime createdAt, OffsetDateTime lastUsedAt) {}

    /** The raw token is returned only here, once. */
    public record CreatedToken(UUID id, Scope scope, String label, String token) {}

    private final JdbcClient db;
    private final BillingService billing;

    IntegrationTokenService(JdbcClient db, BillingService billing) {
        this.db = db;
        this.billing = billing;
    }

    public CreatedToken create(UUID userId, Scope scope, String label) {
        UUID id = UUID.randomUUID();
        String raw = Tokens.random();
        db.sql("INSERT INTO integration_tokens (id, user_id, scope, token_hash, label) VALUES (:id, :user, :scope, :hash, :label)")
                .param("id", id).param("user", userId).param("scope", scope.name())
                .param("hash", Tokens.sha256(raw)).param("label", label)
                .update();
        return new CreatedToken(id, scope, label, raw);
    }

    public List<TokenInfo> list(UUID userId) {
        return db.sql("SELECT id, scope, label, revoked, created_at, last_used_at FROM integration_tokens WHERE user_id = :user ORDER BY created_at")
                .param("user", userId).query(TokenInfo.class).list();
    }

    public boolean revoke(UUID userId, UUID id) {
        return db.sql("UPDATE integration_tokens SET revoked = true WHERE id = :id AND user_id = :user")
                .param("id", id).param("user", userId).update() == 1;
    }

    /** Owner of a live token, only if it was issued for the scope the calling endpoint requires. 402 when a hosted account has no plan. */
    public Optional<UUID> resolve(String rawToken, Scope scope) {
        Optional<UUID> owner = db.sql("UPDATE integration_tokens SET last_used_at = now() WHERE token_hash = :hash AND scope = :scope AND NOT revoked RETURNING user_id")
                .param("hash", Tokens.sha256(rawToken)).param("scope", scope.name())
                .query(UUID.class).optional();
        if (owner.isPresent() && !billing.hasAccess(owner.get())) throw new ApiException(HttpStatus.PAYMENT_REQUIRED, "BILLING_REQUIRED");
        return owner;
    }
}
