package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

class LeaseTest extends ApiTest {

    JsonNode lease(String access, String provider, String device) throws Exception {
        var r = call("POST", "/api/v1/sync/lease", access, Map.of("provider", provider, "deviceId", device));
        assertThat(r.status()).isEqualTo(200);
        return r.body();
    }

    @Test
    void secondDeviceGetsSkipCooldownWhileLeasedAndDuringCooldown() throws Exception {
        String access = accessToken();
        var phone = lease(access, "netflix", "phone");
        assertThat(phone.get("result").asString()).isEqualTo("GRANTED");

        var laptop = lease(access, "netflix", "laptop");
        assertThat(laptop.get("result").asString()).isEqualTo("SKIP_COOLDOWN");
        assertThat(laptop.get("retryAt").asString()).isNotEmpty();

        // The phone finishes: its final push releases the lease into an 8h cooldown with a checkpoint.
        var cooldownUntil = OffsetDateTime.now(ZoneOffset.UTC).plusHours(8).truncatedTo(ChronoUnit.SECONDS);
        push(access, Map.of("deviceId", "phone", "releaseLease", Map.of("provider", "netflix", "status", "COOLDOWN",
                "cooldownUntil", cooldownUntil.toString(), "checkpointJson", "{\"lastItem\":\"80057281\"}")));

        for (String device : List.of("laptop", "phone")) {
            var again = lease(access, "netflix", device);
            assertThat(again.get("result").asString()).isEqualTo("SKIP_COOLDOWN");
            assertThat(OffsetDateTime.parse(again.get("retryAt").asString()).toInstant()).isEqualTo(cooldownUntil.toInstant());
        }

        var status = call("GET", "/api/v1/providers/status", access, null).body().get(0);
        assertThat(status.get("status").asString()).isEqualTo("COOLDOWN");
        assertThat(status.get("lockedByDevice").isNull()).isTrue();
        assertThat(json.readTree(status.get("checkpointJson").asString()).get("lastItem").asString()).isEqualTo("80057281");
    }

    @Test
    void expiredLeaseCanBeTakenOverAndReturnsTheCheckpoint() throws Exception {
        String access = accessToken();
        assertThat(lease(access, "primevideo", "phone").get("result").asString()).isEqualTo("GRANTED");
        // Phone crashed mid-sync; its 5-minute lease runs out.
        db.sql("UPDATE provider_leases SET lease_expires_at = now() - interval '1 second', checkpoint_json = '{\"page\":2}' WHERE provider = 'primevideo' AND locked_by_device = 'phone'").update();

        var laptop = lease(access, "primevideo", "laptop");
        assertThat(laptop.get("result").asString()).isEqualTo("GRANTED");
        assertThat(json.readTree(laptop.get("checkpointJson").asString()).get("page").asInt()).isEqualTo(2);
    }

    @Test
    void racingDevicesGetExactlyOneLease() throws Exception {
        String access = accessToken();
        List<String> results = new ArrayList<>();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var futures = IntStream.range(0, 12)
                    .mapToObj(i -> pool.submit(() -> lease(access, "jiohotstar", "device-" + i).get("result").asString()))
                    .toList();
            for (var f : futures) results.add(f.get());
        }
        assertThat(results).containsOnlyOnce("GRANTED");
        assertThat(results.stream().filter("SKIP_COOLDOWN"::equals)).hasSize(11);
    }

    @Test
    void needsReauthBlocksLeasesUntilTheClientClearsIt() throws Exception {
        String access = accessToken();
        var put = call("PUT", "/api/v1/providers/status", access, Map.of("provider", "crunchyroll", "status", "NEEDS_REAUTH"));
        assertThat(put.status()).isEqualTo(204);
        assertThat(lease(access, "crunchyroll", "phone").get("result").asString()).isEqualTo("NEEDS_REAUTH");

        call("PUT", "/api/v1/providers/status", access, Map.of("provider", "crunchyroll", "status", "IDLE"));
        assertThat(lease(access, "crunchyroll", "phone").get("result").asString()).isEqualTo("GRANTED");
    }

    @Test
    void aWrongDeviceClockCannotBlockAServiceForYears() throws Exception {
        String access = accessToken();
        var weekAhead = OffsetDateTime.now().plusDays(7).plusMinutes(5);
        call("PUT", "/api/v1/providers/status", access, Map.of("provider", "netflix", "status", "COOLDOWN", "cooldownUntil", "2090-01-01T00:00:00Z"));
        assertThat(lease(access, "primevideo", "phone").get("result").asString()).isEqualTo("GRANTED");
        push(access, Map.of("deviceId", "phone", "releaseLease", Map.of("provider", "primevideo", "status", "COOLDOWN", "cooldownUntil", "2090-01-01T00:00:00Z")));

        for (var s : call("GET", "/api/v1/providers/status", access, null).body()) {
            assertThat(OffsetDateTime.parse(s.get("cooldownUntil").asString())).as(s.toString()).isBetween(OffsetDateTime.now().plusDays(6), weekAhead);
        }
        assertThat(lease(access, "netflix", "laptop").get("result").asString()).isEqualTo("SKIP_COOLDOWN");
    }
}
