package com.scrosync.billing;

import com.scrosync.ApiException;
import com.scrosync.billing.BillingService.Confirmation;
import com.scrosync.billing.BillingService.Redirect;
import com.scrosync.billing.BillingService.Status;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@RestController
@RequestMapping("/api/v1/billing")
class BillingController {

    record CheckoutRequest(@NotNull @Pattern(regexp = "monthly|annual|lifetime") String plan) {}

    record IapConfirmRequest(@NotBlank @Pattern(regexp = "apple|google") String store,
                             @NotBlank @Size(max = 16000) String purchaseToken,
                             @NotBlank @Size(max = 256) String productId) {}

    private final BillingService billing;
    private final DodoWebhookVerifier dodoVerifier;
    private final IapkitWebhookVerifier iapkitVerifier;
    private final JsonMapper json;

    BillingController(BillingService billing, DodoWebhookVerifier dodoVerifier, IapkitWebhookVerifier iapkitVerifier,
                      JsonMapper json) {
        this.billing = billing;
        this.dodoVerifier = dodoVerifier;
        this.iapkitVerifier = iapkitVerifier;
        this.json = json;
    }

    @GetMapping("/status")
    Status status(@AuthenticationPrincipal Jwt jwt) {
        return billing.status(UUID.fromString(jwt.getSubject()));
    }

    @PostMapping("/checkout")
    Redirect checkout(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody CheckoutRequest body) {
        return billing.checkout(UUID.fromString(jwt.getSubject()), body.plan());
    }

    @PostMapping("/portal")
    Redirect portal(@AuthenticationPrincipal Jwt jwt) {
        return billing.portal(UUID.fromString(jwt.getSubject()));
    }

    /** Server confirmation used by expo-iap's purchase flow. The user comes from the JWT, never the body. */
    @PostMapping("/iap/confirm")
    Confirmation iapConfirm(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody IapConfirmRequest body) {
        return billing.confirmIap(UUID.fromString(jwt.getSubject()), body.store(), body.purchaseToken(), body.productId());
    }

    /** Dodo Payments webhook. Signature: Standard Webhooks HMAC over webhook-id.webhook-timestamp.raw-body. */
    @PostMapping("/webhook/dodo")
    Map<String, Object> dodoWebhook(@RequestHeader(value = "webhook-id", required = false) String webhookId,
                                    @RequestHeader(value = "webhook-timestamp", required = false) String timestamp,
                                    @RequestHeader(value = "webhook-signature", required = false) String signature,
                                    @RequestBody byte[] rawBody) {
        dodoVerifier.verify(webhookId, timestamp, signature, rawBody);
        JsonNode event;
        try {
            event = json.readTree(new String(rawBody, StandardCharsets.UTF_8));
        } catch (JacksonException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PAYLOAD");
        }
        billing.processDodoEvent(webhookId, event);
        return Map.of("received", true);
    }

    /** IAPKit lifecycle webhook (OpenIAP Commerce Protocol signed delivery). */
    @PostMapping("/webhook/iapkit")
    Map<String, Object> iapkitWebhook(@RequestHeader(value = "openiap-timestamp", required = false) String timestamp,
                                      @RequestHeader(value = "openiap-signature", required = false) String signature,
                                      @RequestBody byte[] rawBody) {
        iapkitVerifier.verify(timestamp, signature, rawBody);
        JsonNode event;
        try {
            event = json.readTree(new String(rawBody, StandardCharsets.UTF_8));
        } catch (JacksonException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PAYLOAD");
        }
        billing.processIapkitEvent(event);
        return Map.of("received", true);
    }
}
