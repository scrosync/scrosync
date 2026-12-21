package com.scrosync.crypto;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.scrosync.ApiException;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class OpenBaoTransitClientTest {

    private final JsonMapper json = JsonMapper.builder().build();
    private HttpServer server;
    private String tokenSeen;

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/transit/", exchange -> {
            try {
                tokenSeen = exchange.getRequestHeaders().getFirst("X-Vault-Token");
                var req = json.readTree(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                String path = exchange.getRequestURI().getPath();
                String response;
                if (path.contains("/encrypt/")) {
                    String plain = req.path("plaintext").asString();
                    String ctx = req.path("context").asString("");
                    String blob = "vault:v1:" + Base64.getEncoder().encodeToString((ctx + ":" + plain).getBytes(StandardCharsets.UTF_8));
                    response = json.writeValueAsString(java.util.Map.of("data", java.util.Map.of("ciphertext", blob)));
                } else {
                    String ctx = req.path("context").asString("");
                    String blob = req.path("ciphertext").asString().substring("vault:v1:".length());
                    String stored = new String(Base64.getDecoder().decode(blob), StandardCharsets.UTF_8);
                    if (!stored.startsWith(ctx + ":")) {
                        exchange.sendResponseHeaders(400, -1);
                        return;
                    }
                    response = json.writeValueAsString(java.util.Map.of("data", java.util.Map.of("plaintext", stored.substring(ctx.length() + 1))));
                }
                byte[] out = response.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, out.length);
                exchange.getResponseBody().write(out);
            } finally {
                exchange.close();
            }
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void encryptsDecryptsWithTokenAndContext() {
        String url = "http://127.0.0.1:" + server.getAddress().getPort();
        var client = new OpenBaoTransitClient(url, "bao-token", "", "scrosync-dek", "transit", "", json);
        byte[] aad = "user-1".getBytes(StandardCharsets.UTF_8);
        byte[] sealed = client.encrypt("secret".getBytes(StandardCharsets.UTF_8), aad);
        assertThat(new String(sealed, StandardCharsets.UTF_8)).startsWith("vault:v1:");
        assertThat(new String(client.decrypt(sealed, aad), StandardCharsets.UTF_8)).isEqualTo("secret");
        assertThat(tokenSeen).isEqualTo("bao-token");
        assertThatThrownBy(() -> client.decrypt(sealed, "user-2".getBytes(StandardCharsets.UTF_8))).isInstanceOf(ApiException.class);
    }

    @Test
    void keyRingDefaultsToOpenBaoProvider() {
        String url = "http://127.0.0.1:" + server.getAddress().getPort();
        var ring = new KeyRing("", "", "", "pepper", "OPENBAO", url, "bao-token", "", "scrosync-dek", "transit", "",
                "", "", "", "", "", "", json);
        assertThat(ring.activeKeyId()).isEqualTo("openbao:scrosync-dek");
        byte[] wrapped = ring.wrapActive("secret".getBytes(StandardCharsets.UTF_8), "aad".getBytes(StandardCharsets.UTF_8));
        assertThat(new String(ring.unwrap("openbao:scrosync-dek", wrapped, "aad".getBytes(StandardCharsets.UTF_8)), StandardCharsets.UTF_8))
                .isEqualTo("secret");
        assertThat(ring.emailHash("a@example.com")).hasSize(64);
    }
}
