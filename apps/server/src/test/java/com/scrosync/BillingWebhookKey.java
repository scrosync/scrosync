package com.scrosync;

import java.util.Base64;

/** Base64 webhook signing secret used only by tests (Dodo's Standard Webhooks format). */
final class BillingWebhookKey {

    static final String RAW = "test-webhook-secret-1234567890";
    static final String VALUE = "whsec_" + Base64.getEncoder().encodeToString(RAW.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    static final String IAPKIT_SECRET = "test-iapkit-webhook-secret";

    private BillingWebhookKey() {}
}
