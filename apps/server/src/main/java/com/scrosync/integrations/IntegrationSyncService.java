package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.billing.BillingService;
import com.scrosync.integrations.ConnectionService.Connection;
import com.scrosync.integrations.ConnectionService.SyncReport;
import com.scrosync.stremio.StremioSync;
import com.scrosync.sync.Revisions;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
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

    public SyncReport sync(UUID user, Connection c) {
        if ("E2EE".equals(revisions.privacyMode(user))) throw new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED");
        if (!billing.hasAccess(user)) throw new ApiException(HttpStatus.PAYMENT_REQUIRED, "BILLING_REQUIRED");
        var creds = connections.credentials(user, c.id());
        try {
            var report = switch (c.type()) {
                case "JELLYFIN", "EMBY" -> mediaServers.sync(user, c, creds);
                case "PLEX" -> plex.sync(user, c, creds);
                case "TRAKT", "SIMKL", "ANILIST" -> trackers.sync(user, c, creds);
                default -> stremio.sync(user, c, creds);
            };
            connections.finish(c.id(), report.status());
            return report;
        } catch (RestClientException e) {
            connections.finish(c.id(), "ERROR");
            throw new ApiException(HttpStatus.BAD_GATEWAY, "UPSTREAM_ERROR");
        }
    }
}
