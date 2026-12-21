package com.scrosync.crypto;

import com.scrosync.ApiException;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.json.JsonMapper;

/**
 * OpenBao / HashiCorp Vault Transit client for wrapping per-user DEKs. The transit key should be
 * created with derived=true so every encrypt/decrypt binds the user AAD as context:
 *   bao write -f transit/keys/scrosync-dek derived=true
 * Auth: token from env/property or token file (read per request for rotation).
 */
final class OpenBaoTransitClient {

    private final URI baseUrl;
    private final String token;
    private final Path tokenFile;
    private final String transitKey;
    private final String mount;
    private final String namespace;
    private final JsonMapper json;

    OpenBaoTransitClient(String baseUrl, String token, String tokenFile, String transitKey, String mount, String namespace, JsonMapper json) {
        if (baseUrl == null || baseUrl.isBlank()) throw new IllegalStateException("scrosync.kms.url is required for OpenBao");
        if (transitKey == null || transitKey.isBlank()) throw new IllegalStateException("scrosync.kms.transit-key is required for OpenBao");
        this.baseUrl = URI.create(baseUrl.replaceAll("/+$", ""));
        this.token = token;
        this.tokenFile = tokenFile == null || tokenFile.isBlank() ? null : Path.of(tokenFile);
        this.transitKey = transitKey;
        this.mount = mount == null || mount.isBlank() ? "transit" : mount;
        this.namespace = namespace == null || namespace.isBlank() ? null : namespace;
        this.json = json;
        if (this.tokenFile == null && (token == null || token.isBlank())) {
            throw new IllegalStateException("OpenBao token or token file is required");
        }
    }

    byte[] encrypt(byte[] plaintext, byte[] aad) {
        var body = new LinkedHashMap<String, Object>();
        body.put("plaintext", Base64.getEncoder().encodeToString(plaintext));
        if (aad != null && aad.length > 0) body.put("context", Base64.getEncoder().encodeToString(aad));
        var response = call("/v1/" + mount + "/encrypt/" + transitKey, body);
        String ciphertext = response.path("data").path("ciphertext").asString();
        if (ciphertext == null || ciphertext.isBlank()) throw new ApiException(HttpStatus.BAD_GATEWAY, "KMS_ERROR");
        return ciphertext.getBytes(StandardCharsets.UTF_8);
    }

    byte[] decrypt(byte[] ciphertext, byte[] aad) {
        var body = new LinkedHashMap<String, Object>();
        body.put("ciphertext", new String(ciphertext, StandardCharsets.UTF_8));
        if (aad != null && aad.length > 0) body.put("context", Base64.getEncoder().encodeToString(aad));
        var response = call("/v1/" + mount + "/decrypt/" + transitKey, body);
        String plain = response.path("data").path("plaintext").asString();
        if (plain == null || plain.isBlank()) throw new ApiException(HttpStatus.BAD_GATEWAY, "KMS_ERROR");
        try {
            return Base64.getDecoder().decode(plain);
        } catch (IllegalArgumentException e) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "KMS_ERROR");
        }
    }

    private tools.jackson.databind.JsonNode call(String path, Object payload) {
        String tokenValue = presentToken();
        if (tokenValue == null) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "KMS_NOT_CONFIGURED");
        try {
            String body = json.writeValueAsString(payload);
            URI url = URI.create(baseUrl + path);
            HttpURLConnection conn = (HttpURLConnection) url.toURL().openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8_000);
            conn.setReadTimeout(15_000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("X-Vault-Token", tokenValue);
            conn.setRequestProperty("X-Vault-Request", "true");
            if (namespace != null) conn.setRequestProperty("X-Vault-Namespace", namespace);
            try (var out = conn.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
            int status = conn.getResponseCode();
            InputStream stream = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
            String response = stream == null ? "" : new String(stream.readAllBytes(), StandardCharsets.UTF_8);
            conn.disconnect();
            if (status < 200 || status >= 300) throw new ApiException(HttpStatus.BAD_GATEWAY, "KMS_ERROR");
            return json.readTree(response);
        } catch (IOException e) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "KMS_UNAVAILABLE");
        }
    }

    private String presentToken() {
        if (tokenFile != null) {
            try {
                String value = Files.readString(tokenFile).trim();
                if (!value.isEmpty()) return value;
            } catch (IOException ignored) {
                // fall back to static token
            }
        }
        return token == null || token.isBlank() ? null : token.trim();
    }
}
