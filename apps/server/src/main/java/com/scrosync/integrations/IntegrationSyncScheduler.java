package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.integrations.ConnectionService.Due;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Periodic two-way sync for media servers/Stremio/trackers. Disabled when interval <= 0 and on CORE-only processes.
 * Every minute it hands the connections whose last run is older than the interval to a few workers, longest wait first.
 * It never waits for them, because all scheduled jobs share one thread.
 */
@Component
public class IntegrationSyncScheduler {

    private static final Logger log = LoggerFactory.getLogger(IntegrationSyncScheduler.class);

    /** Each worker uses at most one of the 10 database connections, so requests always keep most of them. */
    private static final int WORKERS = 4;

    private final ConnectionService connections;
    private final IntegrationSyncService sync;
    private final long intervalMs;
    private final String role;
    private final ExecutorService workers = Executors.newFixedThreadPool(WORKERS, Thread.ofVirtual().name("connector-sync-", 0).factory());
    /** Users waiting for or on a worker. One worker per user, so nobody can fill the pool with slow servers. */
    private final Set<UUID> busy = ConcurrentHashMap.newKeySet();

    IntegrationSyncScheduler(ConnectionService connections, IntegrationSyncService sync,
                             @Value("${scrosync.integrations.sync-interval-ms:900000}") long intervalMs,
                             @Value("${scrosync.role:ALL}") String role) {
        this.connections = connections;
        this.sync = sync;
        this.intervalMs = intervalMs;
        this.role = role == null ? "ALL" : role.trim().toUpperCase(Locale.ROOT);
    }

    @Scheduled(fixedDelay = 60_000, initialDelayString = "${scrosync.integrations.sync-initial-delay-ms:60000}")
    public void syncDueConnections() {
        if (intervalMs <= 0 || "CORE".equals(role)) return;
        long staleSeconds = Math.max(60, intervalMs / 1000);
        var byUser = new LinkedHashMap<UUID, List<Due>>();
        for (var due : connections.dueForSync(staleSeconds)) byUser.computeIfAbsent(due.userId(), u -> new ArrayList<>()).add(due);
        byUser.forEach((user, due) -> {
            if (!busy.add(user)) return;
            workers.execute(() -> {
                try {
                    due.forEach(d -> syncOne(d, staleSeconds));
                } finally {
                    busy.remove(user);
                }
            });
        });
    }

    private void syncOne(Due due, long staleSeconds) {
        try {
            sync.sync(due.userId(), due.id(), staleSeconds);
        } catch (ApiException e) {
            log.debug("scheduled connection sync skipped/failed: {}", e.getMessage());
        } catch (Throwable e) {
            // One connection must not stop the others. The message can hold titles or tokens, so only the type is logged.
            log.warn("scheduled connection sync failed: {}", e.getClass().getName());
        }
    }
}
