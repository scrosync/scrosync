package com.scrosync.integrations;

import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Periodic two-way sync for media servers/Stremio/trackers. Disabled when interval <= 0 and on CORE-only processes.
 * A manual "Sync now" records last_synced_at, so the worker skips connections that are already fresh.
 */
@Component
class IntegrationSyncScheduler {

    private static final Logger log = LoggerFactory.getLogger(IntegrationSyncScheduler.class);

    private final ConnectionService connections;
    private final IntegrationSyncService sync;
    private final long intervalMs;
    private final String role;
    private final AtomicBoolean running = new AtomicBoolean(false);

    IntegrationSyncScheduler(ConnectionService connections, IntegrationSyncService sync,
                             @Value("${scrosync.integrations.sync-interval-ms:900000}") long intervalMs,
                             @Value("${scrosync.role:ALL}") String role) {
        this.connections = connections;
        this.sync = sync;
        this.intervalMs = intervalMs;
        this.role = role == null ? "ALL" : role.trim().toUpperCase(Locale.ROOT);
    }

    @Scheduled(fixedDelayString = "${scrosync.integrations.sync-interval-ms:900000}",
            initialDelayString = "${scrosync.integrations.sync-initial-delay-ms:60000}")
    void syncDueConnections() {
        if (intervalMs <= 0 || "CORE".equals(role) || !running.compareAndSet(false, true)) return;
        try {
            long staleSeconds = Math.max(60, intervalMs / 1000);
            for (var owned : connections.dueForSync(staleSeconds)) {
                try {
                    sync.sync(owned.userId(), owned.connection());
                } catch (RuntimeException e) {
                    // One user's expired trial or unreachable server must not stop other accounts' syncs.
                    log.debug("scheduled connection sync skipped/failed: {}", e.getMessage());
                }
            }
        } finally {
            running.set(false);
        }
    }
}
