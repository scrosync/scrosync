package com.scrosync.crypto;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.scrosync.ApiException;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class AwsKmsClientTest {

    private final JsonMapper json = JsonMapper.builder().build();
    private final List<String> seenTargets = new ArrayList<>();
    private HttpServer server;

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try {
                String target = exchange.getRequestHeaders().getFirst("X-Amz-Target");
                String auth = exchange.getRequestHeaders().getFirst("Authorization");
                seenTargets.add(target + "|" + auth);
                var req = json.readTree(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                String response;
                if (target.endsWith("Encrypt")) {
                    byte[] plain = Base64.getDecoder().decode(req.path("Plaintext").asString());
                    String ctx = req.path("EncryptionContext").path("scrosync").asString("");
                    byte[] blob = (ctx + ":" + Base64.getEncoder().encodeToString(plain)).getBytes(StandardCharsets.UTF_8);
                    response = "{\"CiphertextBlob\":\"" + Base64.getEncoder().encodeToString(blob) + "\"}";
                } else {
                    String ctx = req.path("EncryptionContext").path("scrosync").asString("");
                    byte[] blob = Base64.getDecoder().decode(req.path("CiphertextBlob").asString());
                    String text = new String(blob, StandardCharsets.UTF_8);
                    if (!text.startsWith(ctx + ":")) {
                        exchange.sendResponseHeaders(400, -1);
                        return;
                    }
                    response = "{\"Plaintext\":\"" + text.substring(ctx.length() + 1) + "\"}";
                }
                byte[] out = response.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/x-amz-json-1.1");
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
    void signsKmsRequestsAndBindsEncryptionContext() {
        String endpoint = "http://127.0.0.1:" + server.getAddress().getPort();
        var kms = new AwsKmsClient("key-1", "us-east-1", endpoint, "AKIDTEST", "SECRETTEST", "TOKEN", json);
        byte[] aad = "user-1".getBytes(StandardCharsets.UTF_8);
        byte[] sealed = kms.encrypt("hello".getBytes(StandardCharsets.UTF_8), aad);
        assertThat(new String(kms.decrypt(sealed, aad), StandardCharsets.UTF_8)).isEqualTo("hello");
        assertThat(seenTargets).hasSize(2).allSatisfy(t ->
                assertThat(t).startsWith("TrentService.").contains("AWS4-HMAC-SHA256 Credential=AKIDTEST/").contains("SignedHeaders="));
        assertThatThrownBy(() -> kms.decrypt(sealed, "user-2".getBytes(StandardCharsets.UTF_8))).isInstanceOf(ApiException.class);
    }

    @Test
    void keyRingUsesAwsKmsForEnvelopeAndRequiresEmailPepper() {
        String endpoint = "http://127.0.0.1:" + server.getAddress().getPort();
        var ring = new KeyRing("", "", "", "pepper", "AWS", "", "", "", "", "transit", "", "key-1", "us-east-1", endpoint, "AKID", "SECRET", "", json);
        assertThat(ring.activeKeyId()).isEqualTo("aws-kms:key-1");
        byte[] wrapped = ring.wrapActive("secret".getBytes(StandardCharsets.UTF_8), "aad".getBytes(StandardCharsets.UTF_8));
        assertThat(new String(ring.unwrap("aws-kms:key-1", wrapped, "aad".getBytes(StandardCharsets.UTF_8)), StandardCharsets.UTF_8))
                .isEqualTo("secret");
        assertThat(ring.emailHash("a@example.com")).hasSize(64);
    }
}
