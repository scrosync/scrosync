package com.scrosync.crypto;

import com.scrosync.ApiException;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Minimal AWS KMS Encrypt/Decrypt client for wrapping per-user DEKs. Uses temporary/static IAM
 * credentials from the environment and SigV4 (no AWS SDK dependency, native-image friendly).
 * Configure with scrosync.kms.provider=AWS, scrosync.kms.key-id, scrosync.kms.region and
 * AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (+ optional AWS_SESSION_TOKEN), or the SCROSYNC_KMS_*
 * equivalents. scrosync.kms.endpoint is for tests/LocalStack.
 */
final class AwsKmsClient {

    private static final DateTimeFormatter AMZ_DATE = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);

    private final String keyId;
    private final String region;
    private final URI endpoint;
    private final String accessKey;
    private final String secretKey;
    private final String sessionToken;
    private final JsonMapper json;

    AwsKmsClient(String keyId, String region, String endpoint, String accessKey, String secretKey, String sessionToken, JsonMapper json) {
        this.keyId = keyId;
        this.region = region;
        this.endpoint = URI.create(endpoint == null || endpoint.isBlank()
                ? "https://kms." + region + ".amazonaws.com/" : endpoint);
        this.accessKey = accessKey;
        this.secretKey = secretKey;
        this.sessionToken = sessionToken == null || sessionToken.isBlank() ? null : sessionToken;
        this.json = json;
    }

    byte[] encrypt(byte[] plaintext, byte[] aad) {
        var body = new LinkedHashMap<String, Object>();
        body.put("KeyId", keyId);
        body.put("Plaintext", Base64.getEncoder().encodeToString(plaintext));
        if (aad != null && aad.length > 0) body.put("EncryptionContext", Map.of("scrosync", Base64.getEncoder().encodeToString(aad)));
        JsonNode response = call("TrentService.Encrypt", body);
        return decode(response.path("CiphertextBlob").asString());
    }

    byte[] decrypt(byte[] ciphertext, byte[] aad) {
        var body = new LinkedHashMap<String, Object>();
        body.put("CiphertextBlob", Base64.getEncoder().encodeToString(ciphertext));
        if (aad != null && aad.length > 0) body.put("EncryptionContext", Map.of("scrosync", Base64.getEncoder().encodeToString(aad)));
        JsonNode response = call("TrentService.Decrypt", body);
        return decode(response.path("Plaintext").asString());
    }

    private JsonNode call(String target, Object payload) {
        if (accessKey == null || accessKey.isBlank() || secretKey == null || secretKey.isBlank() || region == null || region.isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "KMS_NOT_CONFIGURED");
        }
        try {
            String body = json.writeValueAsString(payload);
            String host = endpoint.getAuthority();
            String path = endpoint.getPath() == null || endpoint.getPath().isEmpty() ? "/" : endpoint.getPath();
            String amzDate = AMZ_DATE.format(Instant.now());
            String date = amzDate.substring(0, 8);
            String payloadHash = hex(sha256(body.getBytes(StandardCharsets.UTF_8)));
            Map<String, String> headers = new TreeMap<>();
            headers.put("content-type", "application/x-amz-json-1.1");
            headers.put("host", host);
            headers.put("x-amz-date", amzDate);
            headers.put("x-amz-target", target);
            if (sessionToken != null) headers.put("x-amz-security-token", sessionToken);
            StringBuilder canonicalHeaders = new StringBuilder();
            headers.forEach((k, v) -> canonicalHeaders.append(k).append(':').append(v.trim()).append('\n'));
            String signedHeaders = String.join(";", headers.keySet());
            String canonicalRequest = "POST\n" + path + "\n\n" + canonicalHeaders + "\n" + signedHeaders + "\n" + payloadHash;
            String scope = date + "/" + region + "/kms/aws4_request";
            String stringToSign = "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + hex(sha256(canonicalRequest.getBytes(StandardCharsets.UTF_8)));
            byte[] signingKey = hmac(hmac(hmac(hmac(("AWS4" + secretKey).getBytes(StandardCharsets.UTF_8), date), region), "kms"), "aws4_request");
            String signature = hex(hmac(signingKey, stringToSign));
            String authorization = "AWS4-HMAC-SHA256 Credential=" + accessKey + "/" + scope + ", SignedHeaders=" + signedHeaders + ", Signature=" + signature;

            HttpURLConnection conn = (HttpURLConnection) endpoint.toURL().openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8_000);
            conn.setReadTimeout(15_000);
            conn.setDoOutput(true);
            headers.forEach((k, v) -> conn.setRequestProperty(k, v));
            conn.setRequestProperty("Authorization", authorization);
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

    private static byte[] decode(String base64) {
        if (base64 == null || base64.isBlank()) throw new ApiException(HttpStatus.BAD_GATEWAY, "KMS_ERROR");
        try {
            return Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException e) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "KMS_ERROR");
        }
    }

    private static byte[] sha256(byte[] data) {
        try {
            return java.security.MessageDigest.getInstance("SHA-256").digest(data);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] hmac(byte[] key, String data) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String hex(byte[] bytes) {
        return java.util.HexFormat.of().formatHex(bytes);
    }
}
