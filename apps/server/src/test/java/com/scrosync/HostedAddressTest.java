package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/** The hosted default: media servers on private addresses are refused, both when added and at every sync. */
class HostedAddressTest extends ApiTest {

    @DynamicPropertySource
    static void hostedDefault(DynamicPropertyRegistry registry) {
        registry.add("scrosync.integrations.block-private-addresses", () -> "${scrosync.hosted}");
    }

    @Test
    void privateAddressesAreRefusedWhenAddedAndAtEverySync() throws Exception {
        String access = accessToken();
        for (String type : new String[] {"JELLYFIN", "PLEX"}) {
            var body = new java.util.HashMap<>(Map.of("type", type, "baseUrl", UpstreamStub.baseUrl() + "/private", "token", "key", "externalUserId", "u1"));
            var refused = call("POST", "/api/v1/integrations/servers", access, body);
            assertThat(refused.status()).as(String.valueOf(refused.body())).isEqualTo(400);
            assertThat(refused.body().get("error").asString()).isEqualTo("PRIVATE_ADDRESS");

            // The name pointed somewhere else when it was added.
            body.put("baseUrl", "https://1.1.1.1");
            var conn = call("POST", "/api/v1/integrations/servers", access, body);
            assertThat(conn.status()).as(String.valueOf(conn.body())).isEqualTo(201);
            String id = conn.body().get("id").asString();
            db.sql("UPDATE external_connections SET base_url = :url WHERE id = CAST(:id AS uuid)").param("url", UpstreamStub.baseUrl() + "/private").param("id", id).update();
            assertThat(call("POST", "/api/v1/integrations/servers/" + id + "/sync", access, null).body().get("error").asString()).isEqualTo("PRIVATE_ADDRESS");
        }
        assertThat(UpstreamStub.REQUESTS).noneMatch(r -> r.path().startsWith("/private"));
        // Trackers and Stremio are set by the operator, not by users, so they are not checked.
        UpstreamStub.route("GET /stremio-link/api/v2/create", "{\"result\":{\"code\":\"H\",\"link\":\"https://link.stremio.com/?code=H\"}}");
        assertThat(call("POST", "/api/v1/integrations/stremio/link", access, null).status()).isEqualTo(200);
    }
}
