package com.scrosync.billing;

import com.scrosync.ApiException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** OpenIAP Commerce Protocol webhook verification (openiap-signature / openiap-timestamp over raw body). */
@Component
class IapkitWebhookVerifier {

    private static final long TOLERANCE_SECONDS = 300;

    private final BillingSettings settings;

    IapkitWebhookVerifier(BillingSettings settings) {
        this.settings = settings;
    }

    void verify(String timestamp, String signatureHeader, byte[] rawBody) {
        String secret = settings.iapkitWebhookSecret();
        if (secret.isBlank()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_WEBHOOK_UNCONFIGURED");
        if (timestamp == null || !timestamp.matches("\\d{1,12}") || signatureHeader == null || signatureHeader.isBlank()) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_WEBHOOK_SIGNATURE");
        }
        long unixSeconds;
        try {
            unixSeconds = Long.parseLong(timestamp);
        } catch (NumberFormatException e) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_WEBHOOK_SIGNATURE");
        }
        if (Math.abs(Instant.now().getEpochSecond() - unixSeconds) > TOLERANCE_SECONDS) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "WEBHOOK_TIMESTAMP_EXPIRED");
        }
        byte[] expected;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            mac.update(timestamp.getBytes(StandardCharsets.US_ASCII));
            mac.update((byte) '.');
            mac.update(rawBody);
            expected = mac.doFinal();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
        String expectedHex = HexFormat.of().formatHex(expected);
        for (String candidate : signatureHeader.split(",")) {
            String trimmed = candidate.trim();
            if (!trimmed.startsWith("v1=")) continue;
            String presented = trimmed.substring(3).trim().toLowerCase();
            if (MessageDigest.isEqual(expectedHex.getBytes(StandardCharsets.US_ASCII), presented.getBytes(StandardCharsets.US_ASCII))) {
                return;
            }
        }
        throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_WEBHOOK_SIGNATURE");
    }
}
