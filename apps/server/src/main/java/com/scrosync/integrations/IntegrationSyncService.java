package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.billing.BillingService;
import com.scrosync.integrations.ConnectionService.Connection;
import com.scrosync.integrations.ConnectionService.SyncReport;
import com.scrosync.stremio.StremioSync;
import com.scrosync.sync.Revisions;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClientException;

/** Single place that runs one account's external connection sync, shared by the API and the background worker. */
@Service
public class IntegrationSyncService {

    private final ConnectionService connections;
    private final MediaServerConnector mediaServers;
    private final PlexConnector plex;
    private final StremioSync stremio;
    private final TrackerBridge trackers;
    private final Revisions revisions;
    private final BillingService billing;

    IntegrationSyncService(ConnectionService connections, MediaServerConnector mediaServers, PlexConnector plex,
                           StremioSync stremio, TrackerBridge trackers, Revisions revisions, BillingService billing) {
        this.connections = connections;
        this.mediaServers = mediaServers;
        this.plex = plex;
        this.stremio = stremio;
        this.trackers = trackers;
        this.revisions = revisions;
        this.billing = billing;
    }

    /** "Sync now". */
    public SyncReport sync(UUID user, UUID id) {
        connections.get(user, id);
        return sync(user, id, 0).orElseThrow(() -> new ApiException(HttpStatus.CONFLICT, "SYNC_RUNNING"));
    }

    /** Empty when another run has the connection, or ran less than minAgeSeconds ago. */
    Optional<SyncReport> sync(UUID user, UUID id, long minAgeSeconds) {
        if ("E2EE".equals(revisions.privacyMode(user))) throw new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED");
        return connections.claim(user, id, minAgeSeconds).map(c -> run(user, c));
    }

    private SyncReport run(UUID user, Connection c) {
        try {
            // Inside the run, so an account without access is not due again until the next interval.
            if (!billing.hasAccess(user)) throw new ApiException(HttpStatus.PAYMENT_REQUIRED, "BILLING_REQUIRED");
            var creds = connections.credentials(user, c.id());
            var report = switch (c.type()) {
                case "JELLYFIN", "EMBY" -> mediaServers.sync(user, c, creds);
                case "PLEX" -> plex.sync(user, c, creds);
                case "TRAKT", "SIMKL", "ANILIST" -> trackers.sync(user, c, creds);
                default -> stremio.sync(user, c, creds);
            };
            connections.finish(c.id(), report.status());
            return report;
        } catch (HttpClientErrorException.Unauthorized e) {
            connections.finish(c.id(), "NEEDS_REAUTH");
            return new SyncReport(0, 0, 0, "NEEDS_REAUTH");
        } catch (Throwable e) {
            // Whatever went wrong, even running out of memory: release the claim, or nobody can sync this again.
            Thread.interrupted(); // set when the server stops, and an interrupted thread cannot use the database
            connections.finish(c.id(), "ERROR");
            if (e instanceof RestClientException) throw new ApiException(HttpStatus.BAD_GATEWAY, "UPSTREAM_ERROR");
            throw e;
        }
    }
}
