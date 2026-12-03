package com.streamsync.sync;

import com.streamsync.sync.LeaseService.LeaseResult;
import com.streamsync.sync.LeaseService.ProviderStatus;
import com.streamsync.sync.SyncService.PullResponse;
import com.streamsync.sync.SyncService.PushRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
class SyncController {

    record LeaseRequest(@NotBlank @Size(max = 32) String provider, @NotBlank @Size(max = 64) String deviceId) {}

    record StatusUpdate(@NotBlank @Size(max = 32) String provider,
                        @NotNull @Pattern(regexp = LeaseService.RELEASE_STATUSES) String status,
                        OffsetDateTime cooldownUntil) {}

    private final SyncService sync;
    private final LeaseService leases;

    SyncController(SyncService sync, LeaseService leases) {
        this.sync = sync;
        this.leases = leases;
    }

    @PostMapping("/sync/lease")
    LeaseResult lease(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody LeaseRequest r) {
        return leases.acquire(UUID.fromString(jwt.getSubject()), r.provider(), r.deviceId());
    }

    @PostMapping("/sync/push")
    Map<String, Long> push(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody PushRequest r) {
        return Map.of("rev", sync.push(UUID.fromString(jwt.getSubject()), r));
    }

    @GetMapping("/sync/pull")
    PullResponse pull(@AuthenticationPrincipal Jwt jwt,
                      @RequestParam(defaultValue = "0") long sinceRev,
                      @RequestParam(defaultValue = "500") int limit) {
        return sync.pull(UUID.fromString(jwt.getSubject()), sinceRev, Math.clamp(limit, 1, 1000));
    }

    @GetMapping("/providers/status")
    List<ProviderStatus> providerStatus(@AuthenticationPrincipal Jwt jwt) {
        return leases.status(UUID.fromString(jwt.getSubject()));
    }

    @PutMapping("/providers/status")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void setProviderStatus(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody StatusUpdate u) {
        leases.setStatus(UUID.fromString(jwt.getSubject()), u.provider(), u.status(), u.cooldownUntil());
    }
}
