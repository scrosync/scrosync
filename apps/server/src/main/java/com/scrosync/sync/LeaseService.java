package com.scrosync.sync;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import java.util.stream.Stream;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * One device at a time may scrape a given SVOD for a user, and never during its cooldown.
 * This keeps a phone and a laptop from both hitting Netflix within minutes of each other.
 */
@Service
public class LeaseService {

    static final String RELEASE_STATUSES = "IDLE|COOLDOWN|NEEDS_REAUTH|SCHEMA_DRIFT_PAUSED";
    /** Longer than any cooldown a client picks (4 days). A device with a wrong clock must not block a service for years. */
    private static final Duration MAX_COOLDOWN = Duration.ofDays(7);

    /** result: GRANTED, SKIP_COOLDOWN (held by another device or cooling down), NEEDS_REAUTH or SCHEMA_DRIFT_PAUSED. */
    public record LeaseResult(String result, OffsetDateTime leaseExpiresAt, OffsetDateTime retryAt, String checkpointJson) {}

    /** Sent with the final /sync/push of a provider run. checkpointJson is a JSON document encoded as a string. */
    public record LeaseRelease(@NotBlank @Size(max = 32) String provider,
                               @Pattern(regexp = RELEASE_STATUSES) String status,
                               OffsetDateTime cooldownUntil,
                               String checkpointJson) {}

    public record ProviderStatus(String provider, String status, String lockedByDevice, OffsetDateTime leaseExpiresAt,
                                 OffsetDateTime lastSyncedAt, OffsetDateTime cooldownUntil, String checkpointJson) {}

    private record Granted(OffsetDateTime leaseExpiresAt, String checkpointJson) {}

    private final JdbcClient db;

    LeaseService(JdbcClient db) {
        this.db = db;
    }

    public LeaseResult acquire(UUID userId, String provider, String deviceId) {
        var granted = db.sql("""
                INSERT INTO provider_leases AS p (user_id, provider, locked_by_device, lease_expires_at, status)
                VALUES (:user, :provider, :device, now() + interval '5 minutes', 'SYNCING')
                ON CONFLICT (user_id, provider) DO UPDATE
                    SET locked_by_device = EXCLUDED.locked_by_device,
                        lease_expires_at = EXCLUDED.lease_expires_at,
                        status = 'SYNCING'
                    WHERE (p.lease_expires_at IS NULL OR p.lease_expires_at < now())
                      AND (p.cooldown_until IS NULL OR p.cooldown_until <= now())
                      AND p.status NOT IN ('NEEDS_REAUTH', 'SCHEMA_DRIFT_PAUSED')
                RETURNING p.lease_expires_at, p.checkpoint_json
                """).param("user", userId).param("provider", provider).param("device", deviceId)
                .query((rs, row) -> new Granted(rs.getObject("lease_expires_at", OffsetDateTime.class),
                        rs.getString("checkpoint_json"))).optional();
        if (granted.isPresent()) {
            return new LeaseResult("GRANTED", granted.get().leaseExpiresAt(), null, granted.get().checkpointJson());
        }
        var current = status(userId).stream().filter(s -> s.provider().equals(provider)).findFirst().orElseThrow();
        if (current.status().equals("NEEDS_REAUTH") || current.status().equals("SCHEMA_DRIFT_PAUSED")) {
            return new LeaseResult(current.status(), null, null, null);
        }
        var retryAt = Stream.of(current.leaseExpiresAt(), current.cooldownUntil())
                .filter(t -> t != null).max(OffsetDateTime::compareTo).orElse(null);
        return new LeaseResult("SKIP_COOLDOWN", null, retryAt, null);
    }

    /** Runs inside the push transaction. No-op if this device no longer holds the lease. */
    void release(UUID userId, String deviceId, LeaseRelease r) {
        db.sql("""
                UPDATE provider_leases SET
                    locked_by_device = NULL,
                    lease_expires_at = NULL,
                    status = :status,
                    last_synced_at = CASE WHEN :status IN ('IDLE', 'COOLDOWN') THEN now() ELSE last_synced_at END,
                    cooldown_until = :cooldownUntil,
                    checkpoint_json = COALESCE(CAST(:checkpointJson AS jsonb), checkpoint_json)
                WHERE user_id = :user AND provider = :provider AND locked_by_device = :device
                """)
                .param("status", r.status() == null ? "IDLE" : r.status())
                .param("cooldownUntil", capped(r.cooldownUntil())).param("checkpointJson", r.checkpointJson())
                .param("user", userId).param("provider", r.provider()).param("device", deviceId)
                .update();
    }

    public List<ProviderStatus> status(UUID userId) {
        return db.sql("SELECT * FROM provider_leases WHERE user_id = :user ORDER BY provider")
                .param("user", userId).query(ProviderStatus.class).list();
    }

    /** Client-reported FSM state, e.g. NEEDS_REAUTH after a 401, or IDLE after the user signs in again. */
    public void setStatus(UUID userId, String provider, String status, OffsetDateTime cooldownUntil) {
        db.sql("""
                INSERT INTO provider_leases AS p (user_id, provider, status, cooldown_until)
                VALUES (:user, :provider, :status, :cooldownUntil)
                ON CONFLICT (user_id, provider) DO UPDATE SET
                    status = EXCLUDED.status,
                    -- never shortens a cooldown: it protects the user's SVOD account from bans
                    cooldown_until = GREATEST(p.cooldown_until, EXCLUDED.cooldown_until)
                """).param("user", userId).param("provider", provider).param("status", status)
                .param("cooldownUntil", capped(cooldownUntil)).update();
    }

    private static OffsetDateTime capped(OffsetDateTime until) {
        var max = OffsetDateTime.now().plus(MAX_COOLDOWN);
        return until != null && until.isAfter(max) ? max : until;
    }
}
