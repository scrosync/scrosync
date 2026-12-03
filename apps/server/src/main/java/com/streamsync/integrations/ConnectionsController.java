package com.streamsync.integrations;

import com.streamsync.ApiException;
import com.streamsync.integrations.ConnectionService.Connection;
import com.streamsync.integrations.ConnectionService.SyncReport;
import com.streamsync.stremio.StremioSync;
import com.streamsync.sync.Revisions;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.json.JsonMapper;

@RestController
@RequestMapping("/api/v1/integrations")
class ConnectionsController {

    static final String DIRECTIONS = "INBOUND|OUTBOUND|TWO_WAY";

    record CreateServer(@NotBlank @Pattern(regexp = "JELLYFIN|EMBY|PLEX") String type,
                        @NotBlank @Size(max = 500) String baseUrl,
                        @NotBlank @Size(max = 500) String token,
                        @Size(max = 128) String externalUserId,
                        @Pattern(regexp = DIRECTIONS) String syncDirection) {}

    record CompleteTracker(@Size(max = 500) String deviceCode, @Size(max = 4000) String token) {}

    record CompletePlex(@NotBlank @Size(max = 500) String baseUrl, @Pattern(regexp = DIRECTIONS) String syncDirection) {}

    private final ConnectionService connections;
    private final MediaServerConnector mediaServers;
    private final PlexConnector plex;
    private final StremioSync stremio;
    private final TrackerBridge trackers;
    private final Revisions revisions;
    private final JsonMapper json;

    ConnectionsController(ConnectionService connections, MediaServerConnector mediaServers, PlexConnector plex, StremioSync stremio,
                          TrackerBridge trackers, Revisions revisions, JsonMapper json) {
        this.trackers = trackers;
        this.connections = connections;
        this.mediaServers = mediaServers;
        this.plex = plex;
        this.stremio = stremio;
        this.revisions = revisions;
        this.json = json;
    }

    @GetMapping("/servers")
    List<Connection> list(@AuthenticationPrincipal Jwt jwt) {
        return connections.list(user(jwt));
    }

    @PostMapping("/servers")
    @ResponseStatus(HttpStatus.CREATED)
    Connection create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody CreateServer r) {
        return connections.create(user(jwt), r.type(), r.baseUrl(), json.valueToTree(Map.of("token", r.token())), r.externalUserId(), r.syncDirection());
    }

    @DeleteMapping("/servers/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        if (!connections.delete(user(jwt), id)) throw new ApiException(HttpStatus.NOT_FOUND, "CONNECTION_NOT_FOUND");
    }

    @PostMapping("/servers/{id}/sync")
    SyncReport sync(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        UUID user = user(jwt);
        if ("E2EE".equals(revisions.privacyMode(user))) throw new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED");
        var c = connections.get(user, id);
        var creds = connections.credentials(user, id);
        try {
            var report = switch (c.type()) {
                case "JELLYFIN", "EMBY" -> mediaServers.sync(user, c, creds);
                case "PLEX" -> plex.sync(user, c, creds);
                case "TRAKT", "SIMKL", "ANILIST" -> trackers.push(user, c, creds);
                default -> stremio.sync(user, c, creds);
            };
            connections.finish(id, report.status());
            return report;
        } catch (RestClientException e) {
            connections.finish(id, "ERROR");
            throw new ApiException(HttpStatus.BAD_GATEWAY, "UPSTREAM_ERROR");
        }
    }

    @PostMapping("/stremio/link")
    StremioSync.Link stremioLink(@AuthenticationPrincipal Jwt jwt) {
        user(jwt);
        return stremio.createLink();
    }

    /** Poll after the user confirmed the code; 202 while pending. */
    @PostMapping("/stremio/link/{code}")
    ResponseEntity<?> stremioComplete(@AuthenticationPrincipal Jwt jwt, @PathVariable String code,
                                      @RequestParam(defaultValue = "INBOUND") @Pattern(regexp = DIRECTIONS) String syncDirection) {
        UUID user = user(jwt);
        return stremio.readLink(code)
                .<ResponseEntity<?>>map(authKey -> ResponseEntity.status(HttpStatus.CREATED)
                        .body(connections.create(user, "STREMIO", null, json.valueToTree(Map.of("authKey", authKey)), null, syncDirection)))
                .orElseGet(() -> ResponseEntity.accepted().body(Map.of("status", "PENDING")));
    }

    @PostMapping("/trackers/{type:TRAKT|SIMKL|ANILIST}/start")
    TrackerBridge.Start trackerStart(@AuthenticationPrincipal Jwt jwt, @PathVariable String type) {
        user(jwt);
        return trackers.start(type);
    }

    /** Trakt/SIMKL: poll with the device code (202 while pending). AniList: send the pasted token. */
    @PostMapping("/trackers/{type:TRAKT|SIMKL|ANILIST}/complete")
    ResponseEntity<?> trackerComplete(@AuthenticationPrincipal Jwt jwt, @PathVariable String type, @Valid @RequestBody CompleteTracker r) {
        UUID user = user(jwt);
        if ("E2EE".equals(revisions.privacyMode(user))) throw new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED");
        var token = type.equals("ANILIST") ? java.util.Optional.ofNullable(r.token()).filter(t -> !t.isBlank())
                : trackers.poll(type, java.util.Objects.requireNonNull(r.deviceCode(), "deviceCode"));
        return token.<ResponseEntity<?>>map(t -> ResponseEntity.status(HttpStatus.CREATED)
                        .body(connections.create(user, type, null, json.valueToTree(Map.of("token", t)), null, "OUTBOUND")))
                .orElseGet(() -> ResponseEntity.accepted().body(Map.of("status", "PENDING")));
    }

    @PostMapping("/plex/pin")
    PlexConnector.Pin plexPin(@AuthenticationPrincipal Jwt jwt) {
        user(jwt);
        return plex.createPin();
    }

    @PostMapping("/plex/pin/{id}")
    ResponseEntity<?> plexComplete(@AuthenticationPrincipal Jwt jwt, @PathVariable long id, @Valid @RequestBody CompletePlex r) {
        UUID user = user(jwt);
        String token = plex.pinToken(id);
        if (token == null) return ResponseEntity.accepted().body(Map.of("status", "PENDING"));
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(connections.create(user, "PLEX", r.baseUrl(), json.valueToTree(Map.of("token", token)), null, r.syncDirection()));
    }

    private static UUID user(Jwt jwt) {
        return UUID.fromString(jwt.getSubject());
    }
}
