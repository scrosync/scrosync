package com.scrosync.billing;

import com.scrosync.ApiException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** Standard Webhooks HMAC-SHA256 verification for Dodo Payments (webhook-id.webhook-timestamp.raw-body). */
@Component
class DodoWebhookVerifier {

    private static final long TOLERANCE_SECONDS = 300;

    private final BillingSettings settings;

    DodoWebhookVerifier(BillingSettings settings) {
        this.settings = settings;
    }

    void verify(String webhookId, String timestamp, String signatureHeader, byte[] body) {
        String key = settings.dodoWebhookKey();
        if (key.isBlank()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_WEBHOOK_UNCONFIGURED");
        if (webhookId == null || webhookId.isBlank() || timestamp == null || timestamp.isBlank()
                || signatureHeader == null || signatureHeader.isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_WEBHOOK_SIGNATURE");
        }
        long unixSeconds;
        try {
            unixSeconds = Long.parseLong(timestamp.trim());
        } catch (NumberFormatException e) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_WEBHOOK_SIGNATURE");
        }
        if (Math.abs(Instant.now().getEpochSecond() - unixSeconds) > TOLERANCE_SECONDS) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "WEBHOOK_TIMESTAMP_EXPIRED");
        }
        byte[] secret;
        try {
            String raw = key.startsWith("whsec_") ? key.substring("whsec_".length()) : key;
            secret = Base64.getDecoder().decode(raw);
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("Dodo webhook key must be base64 (whsec_...)", e);
        }
        byte[] expected;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret, "HmacSHA256"));
            mac.update((webhookId + "." + timestamp + ".").getBytes(StandardCharsets.UTF_8));
            mac.update(body);
            expected = mac.doFinal();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
        boolean valid = false;
        for (String candidate : signatureHeader.trim().split("\\s+")) {
            if (!candidate.startsWith("v1,")) continue;
            try {
                byte[] decoded = Base64.getDecoder().decode(candidate.substring(3));
                valid |= MessageDigest.isEqual(expected, decoded);
            } catch (IllegalArgumentException ignored) {
                // malformed entry; keep checking other signatures
            }
        }
        if (!valid) throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_WEBHOOK_SIGNATURE");
    }
}
