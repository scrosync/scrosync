package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.integrations.ConnectionService.Connection;
import com.scrosync.integrations.ConnectionService.SyncReport;
import com.scrosync.stremio.StremioSync;
import com.scrosync.sync.Revisions;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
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
    private final IntegrationSyncService syncService;
    private final PlexConnector plex;
    private final StremioSync stremio;
    private final TrackerBridge trackers;
    private final Revisions revisions;
    private final JsonMapper json;

    ConnectionsController(ConnectionService connections, IntegrationSyncService syncService, PlexConnector plex,
                          StremioSync stremio, TrackerBridge trackers, Revisions revisions, JsonMapper json) {
        this.connections = connections;
        this.syncService = syncService;
        this.trackers = trackers;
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
        return connections.create(connectable(jwt), r.type(), r.baseUrl(), json.valueToTree(Map.of("token", pasted(r.token()))), r.externalUserId(), r.syncDirection());
    }

    @DeleteMapping("/servers/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        if (!connections.delete(user(jwt), id)) throw new ApiException(HttpStatus.NOT_FOUND, "CONNECTION_NOT_FOUND");
    }

    @PostMapping("/servers/{id}/sync")
    SyncReport sync(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return syncService.sync(user(jwt), id);
    }

    @PostMapping("/stremio/link")
    StremioSync.Link stremioLink(@AuthenticationPrincipal Jwt jwt) {
        connectable(jwt);
        return stremio.createLink();
    }

    /** Poll after the user confirmed the code; 202 while pending. */
    @PostMapping("/stremio/link/{code}")
    ResponseEntity<?> stremioComplete(@AuthenticationPrincipal Jwt jwt, @PathVariable String code,
                                      @RequestParam(defaultValue = "TWO_WAY") @Pattern(regexp = DIRECTIONS) String syncDirection) {
        UUID user = connectable(jwt);
        return stremio.readLink(code)
                .<ResponseEntity<?>>map(authKey -> ResponseEntity.status(HttpStatus.CREATED)
                        .body(connections.create(user, "STREMIO", null, json.valueToTree(Map.of("authKey", authKey)), null, syncDirection)))
                .orElseGet(() -> ResponseEntity.accepted().body(Map.of("status", "PENDING")));
    }

    @PostMapping("/trackers/{type:TRAKT|SIMKL|ANILIST}/start")
    TrackerBridge.Start trackerStart(@AuthenticationPrincipal Jwt jwt, @PathVariable String type) {
        connectable(jwt);
        return trackers.start(type);
    }

    /** Trakt/SIMKL: poll with the device code (202 while pending). AniList: send the pasted token. */
    @PostMapping("/trackers/{type:TRAKT|SIMKL|ANILIST}/complete")
    ResponseEntity<?> trackerComplete(@AuthenticationPrincipal Jwt jwt, @PathVariable String type, @Valid @RequestBody CompleteTracker r) {
        UUID user = connectable(jwt);
        Optional<Map<String, Object>> credentials = type.equals("ANILIST")
                ? Optional.ofNullable(r.token()).filter(t -> !t.isBlank()).map(t -> Map.of("token", pasted(t)))
                : trackers.poll(type, java.util.Objects.requireNonNull(r.deviceCode(), "deviceCode"));
        return credentials.<ResponseEntity<?>>map(c -> ResponseEntity.status(HttpStatus.CREATED)
                        .body(connections.create(user, type, null, json.valueToTree(c), null, "TWO_WAY")))
                .orElseGet(() -> ResponseEntity.accepted().body(Map.of("status", "PENDING")));
    }

    @PostMapping("/plex/pin")
    PlexConnector.Pin plexPin(@AuthenticationPrincipal Jwt jwt) {
        return plex.createPin(connectable(jwt));
    }

    @PostMapping("/plex/pin/{id}")
    ResponseEntity<?> plexComplete(@AuthenticationPrincipal Jwt jwt, @PathVariable long id, @Valid @RequestBody CompletePlex r) {
        UUID user = connectable(jwt);
        String token = plex.pinToken(user, id);
        if (token == null) return ResponseEntity.accepted().body(Map.of("status", "PENDING"));
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(connections.create(user, "PLEX", r.baseUrl(), json.valueToTree(Map.of("token", token)), null, r.syncDirection()));
    }

    /** The user, unless Strict E2EE is on: the server cannot sync then, so it must not hold sign-ins either. */
    private UUID connectable(Jwt jwt) {
        UUID user = user(jwt);
        if ("E2EE".equals(revisions.privacyMode(user))) throw new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED");
        return user;
    }

    /** Tokens never hold spaces or line breaks; copying from a wrapped line adds them. */
    private static String pasted(String token) {
        return token.replaceAll("[\\s\\p{Cntrl}]", "");
    }

    /** Plex, Stremio or a tracker did not answer while the user was connecting it. */
    @ExceptionHandler(RestClientException.class)
    ResponseEntity<Map<String, String>> upstreamFailed() {
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("error", "UPSTREAM_ERROR"));
    }

    private static UUID user(Jwt jwt) {
        return UUID.fromString(jwt.getSubject());
    }
}
