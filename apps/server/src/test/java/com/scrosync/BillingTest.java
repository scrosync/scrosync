package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import java.util.stream.IntStream;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

class BillingTest extends ApiTest {

    private final HttpClient http = HttpClient.newHttpClient();

    @BeforeAll
    static void providerRoutes() {
        UpstreamStub.route("POST /dodo/checkouts", "{\"checkout_url\":\"https://checkout.example/session\"}");
        UpstreamStub.route("POST /dodo/customers/cus_1/customer-portal/session", "{\"link\":\"https://portal.example/session\"}");
        UpstreamStub.ROUTES.put("POST /iapkit/v1/purchase/verify", (q, body) -> {
            long expires = System.currentTimeMillis() + 30L * 86_400_000L;
            if (body.contains("bad-jws")) {
                return "{\"store\":\"apple\",\"isValid\":false,\"state\":\"INAUTHENTIC\",\"finalVerdict\":true}";
            }
            String store = body.contains("\"store\":\"google\"") ? "google" : "apple";
            if (body.contains("dev.scrosync.hosted.lifetime")) {
                return """
                        {"store":"%s","isValid":true,"state":"ENTITLED","productId":"dev.scrosync.hosted.lifetime",
                         "environment":"Production","commerceEnvironment":"production",
                         "transactionId":"tx-life","originalTransactionId":"orig-life"}
                        """.formatted(store);
            }
            // Apple keeps one original id. Google sends its order id, which is new after every renewal.
            var own = Pattern.compile("own:[0-9a-f-]+").matcher(body);
            String original = own.find() ? own.group() : "orig-monthly";
            return """
                    {"store":"%s","isValid":true,"state":"ENTITLED","productId":"dev.scrosync.hosted.monthly",
                     "environment":"Production","commerceEnvironment":"production",
                     "transactionId":"%s",%s"expiresAt":%d}
                    """.formatted(store, UUID.randomUUID(),
                    store.equals("apple") ? "\"originalTransactionId\":\"" + original + "\"," : "", expires);
        });
        UpstreamStub.ROUTES.put("POST /iapkit/v1/subscriptions/bind-user", (q, body) ->
                body.contains("other-user-token")
                        ? "{\"ok\":true,\"bound\":false,\"reason\":\"bound_to_other_user\"}"
                        : "{\"ok\":true,\"bound\":true,\"reason\":\"bound\"}");
        UpstreamStub.ROUTES.put("GET /iapkit/v2/subscriptions/entitlements", (q, body) -> {
            long expires = System.currentTimeMillis() + 30L * 86_400_000L;
            return """
                    {"userId":"test","productIds":["dev.scrosync.hosted.monthly"],"environmentScope":"all",
                     "subscriptions":[{"productId":"dev.scrosync.hosted.monthly","active":true,"expiresAt":%d}]}
                    """.formatted(expires);
        });
    }

    @Test
    void trialGivesAccessThenExpiresAndBlocksHostedDataApis() throws Exception {
        var session = register(email());
        String access = session.get("accessToken").asString();
        UUID userId = UUID.fromString(session.get("userId").asString());

        var status = call("GET", "/api/v1/billing/status", access, null);
        assertThat(status.status()).isEqualTo(200);
        assertThat(status.body().get("hosted").asBoolean()).isTrue();
        assertThat(status.body().get("hasAccess").asBoolean()).isTrue();
        assertThat(status.body().get("state").asString()).isEqualTo("TRIALING");
        assertThat(status.body().get("trialEndsAt").asString()).isNotBlank();
        assertThat(call("GET", "/api/v1/sync/pull?sinceRev=0&limit=10", access, null).status()).isEqualTo(200);

        db.sql("UPDATE users SET created_at = now() - interval '8 days' WHERE id = :id").param("id", userId).update();
        var expired = call("GET", "/api/v1/billing/status", access, null);
        assertThat(expired.body().get("hasAccess").asBoolean()).isFalse();
        assertThat(expired.body().get("state").asString()).isEqualTo("EXPIRED");

        var blocked = call("GET", "/api/v1/sync/pull?sinceRev=0&limit=10", access, null);
        assertThat(blocked.status()).isEqualTo(402);
        assertThat(blocked.body().get("error").asString()).isEqualTo("BILLING_REQUIRED");
        // Account management and export stay available so users can pay, leave or take their data.
        assertThat(call("GET", "/api/v1/account", access, null).status()).isEqualTo(200);
        assertThat(call("GET", "/api/v1/export/json", access, null).status()).isEqualTo(200);
    }

    @Test
    void dodoCheckoutWebhooksPortalCancellationAndExpiry() throws Exception {
        var session = register(email());
        String access = session.get("accessToken").asString();
        String userId = session.get("userId").asString();
        Map<String, Object> checkoutRequest = Map.of("plan", "annual");
        var checkout = call("POST", "/api/v1/billing/checkout", access, checkoutRequest);
        assertThat(checkout.status()).as(checkout.body().toString()).isEqualTo(200);
        assertThat(checkout.body().get("url").asString()).isEqualTo("https://checkout.example/session");
        var sent = UpstreamStub.sent("POST", "/dodo/checkouts");
        assertThat(sent).isNotEmpty();
        var sentBody = json.readTree(sent.getLast().body());
        assertThat(sentBody.get("product_cart").get(0).get("product_id").asString()).isEqualTo("pdt_annual");
        assertThat(sentBody.get("metadata").get("user_id").asString()).isEqualTo(userId);
        assertThat(sentBody.get("metadata").get("plan").asString()).isEqualTo("annual");
        assertThat(sentBody.get("return_url").asString()).endsWith("/billing?checkout=success");

        DodoTime now = DodoTime.now();
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("subscription_id", "sub_1");
        data.put("status", "active");
        data.put("product_id", "pdt_annual");
        data.put("customer", Map.of("customer_id", "cus_1"));
        data.put("metadata", Map.of("user_id", userId, "plan", "annual"));
        data.put("next_billing_date", now.plusMonths(1).toString());
        data.put("cancel_at_next_billing_date", false);
        var active = dodoWebhook("evt_active_1", "subscription.active", data, now);
        assertThat(active.status()).as(active.body().toString()).isEqualTo(200);

        var status = call("GET", "/api/v1/billing/status", access, null);
        assertThat(status.body().get("hasAccess").asBoolean()).isTrue();
        assertThat(status.body().get("state").asString()).isEqualTo("ACTIVE");
        assertThat(status.body().get("plan").asString()).isEqualTo("annual");
        assertThat(status.body().get("provider").asString()).isEqualTo("DODO");
        assertThat(status.body().get("canManageBilling").asBoolean()).isTrue();

        // Duplicate delivery is acknowledged but not applied twice.
        assertThat(dodoWebhook("evt_active_1", "subscription.active", data, now).status()).isEqualTo(200);
        assertThat(db.sql("SELECT count(*) FROM billing_events WHERE event_id = 'evt_active_1'").query(Long.class).single()).isEqualTo(1);

        var portal = call("POST", "/api/v1/billing/portal", access, null);
        assertThat(portal.status()).isEqualTo(200);
        assertThat(portal.body().get("url").asString()).isEqualTo("https://portal.example/session");

        // Cancel at period end keeps access until the next billing date.
        Map<String, Object> cancelled = new LinkedHashMap<>(data);
        cancelled.put("cancel_at_next_billing_date", true);
        cancelled.put("status", "cancelled");
        assertThat(dodoWebhook("evt_cancel_1", "subscription.cancelled", cancelled, now.plusSeconds(1)).status()).isEqualTo(200);
        var cancelStatus = call("GET", "/api/v1/billing/status", access, null);
        assertThat(cancelStatus.body().get("hasAccess").asBoolean()).isTrue();
        assertThat(cancelStatus.body().get("cancelAtPeriodEnd").asBoolean()).isTrue();

        // An out-of-order older event must not overwrite newer state.
        assertThat(dodoWebhook("evt_old_1", "subscription.active", data, now.minusSeconds(60)).status()).isEqualTo(200);
        assertThat(call("GET", "/api/v1/billing/status", access, null).body().get("cancelAtPeriodEnd").asBoolean()).isTrue();

        assertThat(dodoWebhook("evt_expired_1", "subscription.expired", data, now.plusSeconds(2)).status()).isEqualTo(200);
        var expired = call("GET", "/api/v1/billing/status", access, null);
        assertThat(expired.body().get("hasAccess").asBoolean()).isFalse();
        assertThat(expired.body().get("state").asString()).isEqualTo("EXPIRED");
        assertThat(call("GET", "/api/v1/sync/pull?sinceRev=0&limit=10", access, null).status()).isEqualTo(402);
    }

    @Test
    void dodoWebhookRejectsBadSignatureAndStaleTimestamp() throws Exception {
        var session = register(email());
        String userId = session.get("userId").asString();
        Map<String, Object> data = Map.of("payment_id", "pay_1", "product_id", "pdt_lifetime",
                "customer", Map.of("customer_id", "cus_1"),
                "metadata", Map.of("user_id", userId, "plan", "lifetime"));
        String body = json.writeValueAsString(Map.of("type", "payment.succeeded", "timestamp", DodoTime.now().toString(), "data", data));

        var unsigned = rawDodo("/api/v1/billing/webhook/dodo", body, "evt_bad", DodoTime.now().epochSecond, "v1,AAAA");
        assertThat(unsigned.status()).isEqualTo(401);
        var stale = rawDodo("/api/v1/billing/webhook/dodo", body, "evt_stale", DodoTime.now().epochSecond - 600, null);
        assertThat(stale.status()).isEqualTo(401);
        assertThat(stale.body().get("error").asString()).isEqualTo("WEBHOOK_TIMESTAMP_EXPIRED");
    }

    @Test
    void lifetimePaymentIsPermanentAndNotOverwrittenBySubscriptionEvents() throws Exception {
        var session = register(email());
        String access = session.get("accessToken").asString();
        String userId = session.get("userId").asString();
        Map<String, Object> payment = Map.of(
                "payment_id", "pay_1", "product_id", "pdt_lifetime",
                "customer", Map.of("customer_id", "cus_life"),
                "metadata", Map.of("user_id", userId, "plan", "lifetime"));
        assertThat(dodoWebhook("evt_life_1", "payment.succeeded", payment, DodoTime.now()).status()).isEqualTo(200);
        var status = call("GET", "/api/v1/billing/status", access, null);
        assertThat(status.body().get("state").asString()).isEqualTo("LIFETIME");
        assertThat(status.body().get("lifetime").asBoolean()).isTrue();
        assertThat(status.body().get("hasAccess").asBoolean()).isTrue();
        assertThat(call("POST", "/api/v1/billing/checkout", access, Map.of("plan", "monthly")).status()).isEqualTo(409);

        Map<String, Object> sub = Map.of("subscription_id", "sub_x", "product_id", "pdt_monthly",
                "customer", Map.of("customer_id", "cus_life"),
                "metadata", Map.of("user_id", userId, "plan", "monthly"),
                "next_billing_date", DodoTime.now().plusMonths(1).toString());
        assertThat(dodoWebhook("evt_life_sub", "subscription.active", sub, DodoTime.now().plusSeconds(5)).status()).isEqualTo(200);
        assertThat(call("GET", "/api/v1/billing/status", access, null).body().get("state").asString()).isEqualTo("LIFETIME");
    }

    @Test
    void iapkitConfirmsMonthlyAndLifetimeAndAppliesLifecycleWebhooks() throws Exception {
        var session = register(email());
        String access = session.get("accessToken").asString();
        String userId = session.get("userId").asString();

        var confirm = call("POST", "/api/v1/billing/iap/confirm", access,
                Map.of("store", "apple", "purchaseToken", "jws-monthly", "productId", "dev.scrosync.hosted.monthly"));
        assertThat(confirm.status()).as(confirm.body().toString()).isEqualTo(200);
        assertThat(confirm.body().get("status").asString()).isEqualTo("entitled");
        var status = call("GET", "/api/v1/billing/status", access, null);
        assertThat(status.body().get("hasAccess").asBoolean()).isTrue();
        assertThat(status.body().get("state").asString()).isEqualTo("ACTIVE");
        assertThat(status.body().get("provider").asString()).isEqualTo("APPLE");
        assertThat(status.body().get("plan").asString()).isEqualTo("monthly");
        assertThat(status.body().get("currentPeriodEnd").asString()).isNotBlank();

        // Invalid receipt is rejected without granting.
        var invalid = call("POST", "/api/v1/billing/iap/confirm", access,
                Map.of("store", "apple", "purchaseToken", "bad-jws", "productId", "dev.scrosync.hosted.monthly"));
        assertThat(invalid.status()).isEqualTo(200);
        assertThat(invalid.body().get("status").asString()).isEqualTo("invalid");

        // IAPKit lifecycle webhook: cancelled at period end keeps access until expiry.
        long future = System.currentTimeMillis() + 30L * 86_400_000L;
        Map<String, Object> sub = new LinkedHashMap<>();
        sub.put("productId", "dev.scrosync.hosted.monthly");
        sub.put("state", "Active");
        sub.put("active", true);
        sub.put("willRenew", false);
        sub.put("expiresAt", future);
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("eventId", "evt_iap_cancel");
        event.put("eventType", "subscription.canceled");
        event.put("eventVersion", "1.0");
        event.put("occurredAt", System.currentTimeMillis());
        event.put("processedAt", System.currentTimeMillis());
        event.put("store", "apple");
        event.put("environment", "production");
        event.put("userId", userId);
        event.put("productId", "dev.scrosync.hosted.monthly");
        event.put("subscription", sub);
        var hook = iapkitWebhook(json.writeValueAsString(event), "evt_iap_cancel");
        assertThat(hook.status()).as(hook.body().toString()).isEqualTo(200);
        var cancelStatus = call("GET", "/api/v1/billing/status", access, null);
        assertThat(cancelStatus.body().get("hasAccess").asBoolean()).isTrue();
        assertThat(cancelStatus.body().get("cancelAtPeriodEnd").asBoolean()).isTrue();

        Map<String, Object> revoke = new LinkedHashMap<>(event);
        revoke.put("eventId", "evt_iap_revoke");
        revoke.put("eventType", "entitlement.revoked");
        revoke.put("occurredAt", System.currentTimeMillis() + 1000);
        revoke.remove("subscription");
        assertThat(iapkitWebhook(json.writeValueAsString(revoke), "evt_iap_revoke").status()).isEqualTo(200);
        assertThat(call("GET", "/api/v1/billing/status", access, null).body().get("hasAccess").asBoolean()).isFalse();

        // Google Play lifetime purchase is a one-time grant tied to this user.
        var lifetime = call("POST", "/api/v1/billing/iap/confirm", access,
                Map.of("store", "google", "purchaseToken", "google-life", "productId", "dev.scrosync.hosted.lifetime"));
        assertThat(lifetime.status()).as(lifetime.body().toString()).isEqualTo(200);
        assertThat(lifetime.body().get("status").asString()).isEqualTo("entitled");
        var lifeStatus = call("GET", "/api/v1/billing/status", access, null);
        assertThat(lifeStatus.body().get("state").asString()).isEqualTo("LIFETIME");
        assertThat(lifeStatus.body().get("provider").asString()).isEqualTo("GOOGLE");

        String otherAccess = accessToken();
        var conflict = call("POST", "/api/v1/billing/iap/confirm", otherAccess,
                Map.of("store", "google", "purchaseToken", "google-life", "productId", "dev.scrosync.hosted.lifetime"));
        assertThat(conflict.status()).isEqualTo(200);
        assertThat(conflict.body().get("status").asString()).isEqualTo("ownership_conflict");
    }

    @Test
    void iapkitWebhookVerifiesSignatureAndTimestamp() throws Exception {
        Map<String, Object> event = Map.of(
                "eventId", "evt_bad_sig", "eventType", "entitlement.revoked", "eventVersion", "1.0",
                "store", "apple", "environment", "production",
                "userId", UUID.randomUUID().toString(), "productId", "dev.scrosync.hosted.monthly");
        String body = json.writeValueAsString(event);
        long now = Instant.now().getEpochSecond();
        var bad = rawIapkit(body, String.valueOf(now), "v1=" + "0".repeat(64));
        assertThat(bad.status()).isEqualTo(401);
        var stale = rawIapkit(body, String.valueOf(now - 600), "v1=" + "0".repeat(64));
        assertThat(stale.status()).isEqualTo(401);
        assertThat(stale.body().get("error").asString()).isEqualTo("WEBHOOK_TIMESTAMP_EXPIRED");
    }

    @Test
    void anOldSubscriptionNeverOverwritesTheOneStillPaid() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        user.dodo("subscription.active", user.subscription("old", "pdt_monthly", now.plusMonths(1)), now);
        user.dodo("subscription.active", user.subscription("new", "pdt_annual", now.plusMonths(12)), now.plusSeconds(1));
        assertThat(user.status().get("plan").asString()).isEqualTo("annual");

        // The old plan renews, is cancelled and an older event of it arrives late: the annual plan stays.
        user.dodo("subscription.renewed", user.subscription("old", "pdt_monthly", now.plusMonths(2)), now.plusSeconds(2));
        user.dodo("subscription.cancelled", user.subscription("old", "pdt_monthly", now.plusMonths(2)), now.plusSeconds(4));
        user.dodo("subscription.updated", user.subscription("old", "pdt_monthly", now.plusMonths(24)), now.plusSeconds(3));
        assertThat(user.status().get("state").asString()).isEqualTo("ACTIVE");
        assertThat(user.status().get("plan").asString()).isEqualTo("annual");

        // With both still charging, the end of one falls back to the other at once.
        user.dodo("subscription.active", user.subscription("third", "pdt_monthly", now.plusMonths(1)), now.plusSeconds(5));
        user.dodo("subscription.expired", user.subscription("new", "pdt_annual", now.plusMonths(12)), now.plusSeconds(6));
        assertThat(user.status().get("state").asString()).isEqualTo("ACTIVE");
        assertThat(user.status().get("plan").asString()).isEqualTo("monthly");
        user.dodo("subscription.expired", user.subscription("third", "pdt_monthly", now.plusMonths(1)), now.plusSeconds(7));
        assertThat(user.status().get("state").asString()).isEqualTo("EXPIRED");
    }

    @Test
    void aPortalPlanChangeFollowsTheProductNotTheOldMetadata() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        user.dodo("subscription.active", user.subscription("s", "pdt_monthly", now.plusMonths(1)), now);
        var changed = user.subscription("s", "pdt_annual", now.plusMonths(12));
        changed.put("metadata", Map.of("user_id", user.id, "plan", "monthly"));
        user.dodo("subscription.plan_changed", changed, now.plusSeconds(1));
        assertThat(user.status().get("plan").asString()).isEqualTo("annual");
        // A product that left the configuration keeps the plan the subscription already had.
        user.dodo("subscription.renewed", user.subscription("s", "pdt_retired", now.plusMonths(24)), now.plusSeconds(2));
        assertThat(user.status().get("plan").asString()).isEqualTo("annual");
        assertThat(user.status().get("currentPeriodEnd").asString()).startsWith(now.plusMonths(24).toString().substring(0, 10));
    }

    @Test
    void storeAndWebPlansDoNotTouchEachOther() throws Exception {
        var user = new Buyer();
        assertThat(user.confirm("apple", "monthly").get("status").asString()).isEqualTo("entitled");
        DodoTime now = DodoTime.now();
        user.dodo("subscription.active", user.subscription("web", "pdt_annual", now.plusMonths(12)), now);
        user.iapkit("apple", "subscription.expired", Map.of("active", false, "willRenew", false, "expiresAt", now.value.toEpochMilli()));
        var afterApple = user.status();
        assertThat(afterApple.get("state").asString()).isEqualTo("ACTIVE");
        assertThat(afterApple.get("provider").asString()).isEqualTo("DODO");

        // Confirming a monthly store plan must not shorten the annual web plan or hide its portal.
        assertThat(user.confirm("apple", "monthly").get("status").asString()).isEqualTo("entitled");
        var both = user.status();
        assertThat(both.get("plan").asString()).isEqualTo("annual");
        assertThat(both.get("canManageBilling").asBoolean()).isTrue();

        // The web plan ends first: the store plan still gives access, and the portal stays open for old invoices.
        user.dodo("subscription.expired", user.subscription("web", "pdt_annual", now.plusMonths(12)), now.plusSeconds(3));
        var storeOnly = user.status();
        assertThat(storeOnly.get("state").asString()).isEqualTo("ACTIVE");
        assertThat(storeOnly.get("provider").asString()).isEqualTo("APPLE");
        assertThat(storeOnly.get("canManageBilling").asBoolean()).isTrue();
    }

    @Test
    void restoringAPurchaseKeepsTheCancellation() throws Exception {
        var user = new Buyer();
        user.confirm("google", "monthly");
        long end = Instant.now().plus(40, ChronoUnit.DAYS).toEpochMilli();
        user.iapkit("google", "subscription.canceled", Map.of("active", true, "willRenew", false, "expiresAt", end));
        assertThat(user.status().get("cancelAtPeriodEnd").asBoolean()).isTrue();
        user.confirm("google", "monthly");
        assertThat(user.status().get("cancelAtPeriodEnd").asBoolean()).isTrue();
    }

    @Test
    void aDeclinedCardChangesNothing() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        user.dodo("subscription.failed", user.subscription("declined", "pdt_monthly", now.plusMonths(1)), now);
        var pending = user.subscription("pending", "pdt_monthly", now.plusMonths(1));
        pending.put("status", "pending");
        user.dodo("subscription.updated", pending, now);
        assertThat(user.status().get("state").asString()).isEqualTo("TRIALING");

        user.dodo("subscription.active", user.subscription("paid", "pdt_annual", now.plusMonths(12)), now.plusSeconds(1));
        user.dodo("subscription.failed", user.subscription("declined2", "pdt_monthly", now.plusMonths(1)), now.plusSeconds(2));
        assertThat(user.status().get("state").asString()).isEqualTo("ACTIVE");
    }

    @Test
    void onlyALifetimeProductGrantsLifetime() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        // Metadata can be set by the customer through a static payment link, so it proves nothing.
        user.dodo("payment.succeeded", user.payment("p1", Map.of("subscription_id", "sub_x", "charge_type", "new")), now);
        user.dodo("payment.succeeded", user.payment("p2", Map.of("subscription_ids", List.of("sub_x", "sub_y"))), now);
        user.dodo("payment.succeeded", user.payment("p3", Map.of("product_cart", List.of(Map.of("product_id", "pdt_other", "quantity", 1)))), now);
        assertThat(user.status().get("state").asString()).isEqualTo("TRIALING");
        user.dodo("subscription.active", user.subscription("cheap", "pdt_other", now.plusMonths(12)), now);
        assertThat(user.status().get("state").asString()).isEqualTo("TRIALING");

        user.buyLifetime("p4", now);
        assertThat(user.status().get("state").asString()).isEqualTo("LIFETIME");
    }

    @Test
    void aRefundEndsOnlyThePurchaseThatWasRefunded() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        user.dodo("subscription.active", user.subscription("m", "pdt_monthly", now.plusMonths(1)), now);
        user.buyLifetime("first", now.plusSeconds(1));
        user.buyLifetime("second", now.plusSeconds(2));

        // Refund and dispute payloads carry no ScroSync metadata.
        user.dodo("refund.succeeded", Map.of("payment_id", user.key("second"), "is_partial", true, "metadata", Map.of()), now.plusSeconds(3));
        user.dodo("refund.succeeded", Map.of("payment_id", user.key("second"), "is_partial", false, "metadata", Map.of()), now.plusSeconds(4));
        assertThat(user.status().get("state").asString()).isEqualTo("LIFETIME");
        user.dodo("dispute.accepted", Map.of("payment_id", user.key("first"), "dispute_status", "dispute_accepted"), now.plusSeconds(5));
        assertThat(user.status().get("state").asString()).isEqualTo("ACTIVE");
        assertThat(user.status().get("plan").asString()).isEqualTo("monthly");

        // The refund can arrive before a payment event that Dodo had to retry.
        user.dodo("refund.succeeded", Map.of("payment_id", user.key("late"), "is_partial", false, "metadata", Map.of()), now.plusSeconds(7));
        user.buyLifetime("late", now.plusSeconds(6));
        assertThat(user.status().get("state").asString()).isEqualTo("ACTIVE");
        // A new purchase after the refunds counts again.
        user.buyLifetime("again", now.plusSeconds(8));
        assertThat(user.status().get("state").asString()).isEqualTo("LIFETIME");
    }

    @Test
    void aRenewingPlanBlocksASecondCheckoutButNotLifetime() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        user.dodo("subscription.active", user.subscription("m", "pdt_monthly", now.plusMonths(1)), now);
        var second = user.checkout("annual");
        assertThat(second.status()).isEqualTo(409);
        assertThat(second.body().get("error").asString()).isEqualTo("ALREADY_SUBSCRIBED");
        assertThat(user.checkout("lifetime").status()).isEqualTo(200);

        // A failed renewal can still be retried and charged, so it blocks as well.
        user.dodo("subscription.on_hold", user.subscription("m", "pdt_monthly", now.plusMonths(1)), now.plusSeconds(1));
        assertThat(user.checkout("monthly").status()).isEqualTo(409);

        var cancelling = user.subscription("m", "pdt_monthly", now.plusMonths(1));
        cancelling.put("cancel_at_next_billing_date", true);
        user.dodo("subscription.updated", cancelling, now.plusSeconds(2));
        assertThat(user.status().get("cancelAtPeriodEnd").asBoolean()).isTrue();
        assertThat(user.checkout("annual").status()).isEqualTo(200);
    }

    @Test
    void aWebRenewalHasThreeDaysToArrive() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        user.dodo("subscription.active", user.subscription("m", "pdt_monthly", now.minusSeconds(2 * 86_400)), now);
        assertThat(user.status().get("state").asString()).isEqualTo("ACTIVE");
        assertThat(call("GET", "/api/v1/sync/pull?sinceRev=0&limit=10", user.access, null).status()).isEqualTo(200);
        user.dodo("subscription.updated", user.subscription("m", "pdt_monthly", now.minusSeconds(4 * 86_400)), now.plusSeconds(1));
        assertThat(user.status().get("state").asString()).isEqualTo("EXPIRED");
    }

    @Test
    void deletingAnAccountFirstCancelsItsWebPlans() throws Exception {
        var user = new Buyer();
        DodoTime now = DodoTime.now();
        user.dodo("subscription.active", user.subscription("a", "pdt_monthly", now.plusMonths(1)), now);
        user.dodo("subscription.past_due", user.subscription("b", "pdt_annual", now.plusMonths(12)), now);
        user.dodo("subscription.expired", user.subscription("gone", "pdt_monthly", now.plusMonths(1)), now);
        String a = "/dodo/subscriptions/" + user.key("a");
        String b = "/dodo/subscriptions/" + user.key("b");
        UpstreamStub.route("PATCH " + a, "{\"status\":\"cancelled\"}");
        UpstreamStub.route("PATCH " + b, "!429");
        UpstreamStub.route("GET " + b, "!429");

        assertThat(call("DELETE", "/api/v1/account", user.access, Map.of("password", "wrong-password")).status()).isEqualTo(401);
        assertThat(UpstreamStub.sent("PATCH", a)).isEmpty();
        var stopped = user.delete();
        assertThat(stopped.status()).isEqualTo(502);
        assertThat(stopped.body().get("error").asString()).isEqualTo("PLAN_CANCEL_FAILED");
        assertThat(user.exists()).isTrue();

        // Second try: Dodo refuses to cancel a cancelled subscription, and says so when asked.
        for (String path : List.of(a, b)) {
            UpstreamStub.route("PATCH " + path, "!429");
            UpstreamStub.route("GET " + path, "{\"status\":\"cancelled\"}");
        }
        assertThat(user.delete().status()).isEqualTo(204);
        assertThat(user.exists()).isFalse();
        assertThat(json.readTree(UpstreamStub.sent("PATCH", a).getFirst().body()).get("status").asString()).isEqualTo("cancelled");
        assertThat(UpstreamStub.sent("PATCH", "/dodo/subscriptions/" + user.key("gone"))).isEmpty();

        // Events for the deleted account are accepted, so the provider stops retrying them.
        user.dodo("subscription.renewed", user.subscription("a", "pdt_monthly", now.plusMonths(2)), now.plusSeconds(5));
        user.buyLifetime("after", now.plusSeconds(5));
        user.iapkit("apple", "subscription.renewed", Map.of("active", true, "willRenew", true, "expiresAt", now.plusMonths(1).value.toEpochMilli()));
    }

    @Test
    void deletingAnAccountForgetsItsStorePurchasesEvenWhenIapkitIsDown() throws Exception {
        for (String answer : List.of("{\"ok\":true,\"jobId\":\"j\",\"status\":\"queued\"}", "!429")) {
            var user = new Buyer();
            user.confirm("apple", "monthly");
            UpstreamStub.route("POST /iapkit/v2/subscriptions/user-erasure", answer);
            assertThat(user.delete().status()).isEqualTo(204);
            assertThat(UpstreamStub.sent("POST", "/iapkit/v2/subscriptions/user-erasure").getLast().body()).contains(user.id);
        }
    }

    @Test
    void expiredAccountsCanRevokeAndDisconnectButNotSync() throws Exception {
        var user = new Buyer();
        String scrobble = integrationToken(user.access, "SCROBBLE_API");
        String plex = integrationToken(user.access, "WEBHOOK_PLEX");
        db.sql("UPDATE users SET created_at = now() - interval '8 days' WHERE id = CAST(:id AS uuid)").param("id", user.id).update();

        var listed = call("GET", "/api/v1/tokens", user.access, null);
        assertThat(listed.status()).isEqualTo(200);
        assertThat(call("POST", "/api/v1/tokens", user.access, Map.of("scope", "SCROBBLE_API", "label", "new")).status()).isEqualTo(402);
        assertThat(call("GET", "/api/v1/integrations/servers", user.access, null).status()).isEqualTo(200);
        assertThat(call("DELETE", "/api/v1/integrations/servers/" + UUID.randomUUID(), user.access, null).status()).isNotEqualTo(402);
        assertThat(call("POST", "/api/v1/integrations/servers/" + UUID.randomUUID() + "/sync", user.access, null).status()).isEqualTo(402);

        // A working token of an expired account says what is wrong instead of looking invalid.
        for (var r : List.of(
                call("POST", "/api/v1/scrobble/stop", scrobble, Map.of("canonicalKey", "movie:tmdb:603", "progress", 95)),
                call("POST", "/api/v1/integrations/webhook/plex/" + plex, null, Map.of()))) {
            assertThat(r.status()).isEqualTo(402);
            assertThat(r.body().get("error").asString()).isEqualTo("BILLING_REQUIRED");
        }
        for (var token : listed.body()) {
            assertThat(call("DELETE", "/api/v1/tokens/" + token.get("id").asString(), user.access, null).status()).isEqualTo(204);
        }
        assertThat(call("POST", "/api/v1/scrobble/stop", scrobble, Map.of("canonicalKey", "movie:tmdb:603")).status()).isEqualTo(401);
    }

    @Test
    void manyCheckoutsAtOnceDoNotExhaustTheDatabasePool() throws Exception {
        var user = new Buyer();
        try (var pool = Executors.newFixedThreadPool(30)) {
            var calls = IntStream.range(0, 30).mapToObj(i -> pool.submit(() -> user.checkout("monthly").status())).toList();
            for (var c : calls) assertThat(c.get()).isEqualTo(200);
        }
    }

    /** A new account and the provider events about it. Ids are unique per account: all tests share one database. */
    private final class Buyer {
        final String access;
        final String id;

        Buyer() throws Exception {
            var session = register(email());
            access = session.get("accessToken").asString();
            id = session.get("userId").asString();
        }

        String key(String name) {
            return name + "_" + id;
        }

        JsonNode status() throws Exception {
            return call("GET", "/api/v1/billing/status", access, null).body();
        }

        Res checkout(String plan) throws Exception {
            return call("POST", "/api/v1/billing/checkout", access, Map.of("plan", plan));
        }

        Res delete() throws Exception {
            return call("DELETE", "/api/v1/account", access, Map.of("password", PASSWORD));
        }

        boolean exists() {
            return db.sql("SELECT count(*) FROM users WHERE id = CAST(:id AS uuid)").param("id", id).query(Integer.class).single() == 1;
        }

        Map<String, Object> subscription(String name, String product, DodoTime next) {
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("subscription_id", key(name));
            data.put("status", "active");
            data.put("product_id", product);
            data.put("customer", Map.of("customer_id", key("cus")));
            data.put("metadata", Map.of("user_id", id, "plan", product.equals("pdt_annual") ? "annual" : "monthly"));
            data.put("next_billing_date", next.toString());
            data.put("cancel_at_next_billing_date", false);
            return data;
        }

        Map<String, Object> payment(String name, Map<String, Object> extra) {
            Map<String, Object> data = new LinkedHashMap<>(extra);
            data.put("payment_id", key(name));
            data.put("customer", Map.of("customer_id", key("cus")));
            data.put("metadata", Map.of("user_id", id, "plan", "lifetime"));
            return data;
        }

        void buyLifetime(String name, DodoTime at) throws Exception {
            dodo("payment.succeeded", payment(name, Map.of("product_cart", List.of(Map.of("product_id", "pdt_lifetime", "quantity", 1)))), at);
        }

        void dodo(String type, Map<String, Object> data, DodoTime at) throws Exception {
            var r = dodoWebhook("evt_" + UUID.randomUUID(), type, data, at);
            assertThat(r.status()).as(r.body().toString()).isEqualTo(200);
        }

        /** The stub derives the store transaction from the token, so every account buys its own. */
        JsonNode confirm(String store, String plan) throws Exception {
            var r = call("POST", "/api/v1/billing/iap/confirm", access,
                    Map.of("store", store, "purchaseToken", "own:" + id, "productId", "dev.scrosync.hosted." + plan));
            assertThat(r.status()).as(r.body().toString()).isEqualTo(200);
            return r.body();
        }

        void iapkit(String store, String type, Map<String, Object> subscription) throws Exception {
            Map<String, Object> event = new LinkedHashMap<>();
            event.put("eventId", "evt_" + UUID.randomUUID());
            event.put("eventType", type);
            event.put("eventVersion", "1.0");
            event.put("occurredAt", System.currentTimeMillis());
            event.put("store", store);
            event.put("environment", "production");
            event.put("userId", id);
            event.put("productId", "dev.scrosync.hosted.monthly");
            event.put("subscription", subscription);
            var r = iapkitWebhook(json.writeValueAsString(event), "unused");
            assertThat(r.status()).as(r.body().toString()).isEqualTo(200);
        }
    }

    private Res dodoWebhook(String eventId, String type, Map<String, Object> data, DodoTime at) throws Exception {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", type);
        event.put("timestamp", at.toString());
        event.put("data", data);
        String body = json.writeValueAsString(event);
        return rawDodo("/api/v1/billing/webhook/dodo", body, eventId, at.epochSecond, null);
    }

    private Res rawDodo(String path, String body, String eventId, long timestamp, String forcedSignature) throws Exception {
        String signature = forcedSignature != null ? forcedSignature : signDodo(eventId, timestamp, body);
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                .header("Content-Type", "application/json")
                .header("webhook-id", eventId)
                .header("webhook-timestamp", String.valueOf(timestamp))
                .header("webhook-signature", signature)
                .POST(BodyPublishers.ofString(body)).build();
        HttpResponse<String> response = http.send(request, BodyHandlers.ofString());
        return new Res(response.statusCode(), json.readTree(response.body().isEmpty() ? "null" : response.body()), response.headers());
    }

    private Res iapkitWebhook(String body, String eventId) throws Exception {
        long now = Instant.now().getEpochSecond();
        return rawIapkit(body, String.valueOf(now), signIapkit(String.valueOf(now), body));
    }

    private Res rawIapkit(String body, String timestamp, String signature) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/v1/billing/webhook/iapkit"))
                .header("Content-Type", "application/json")
                .header("openiap-timestamp", timestamp)
                .header("openiap-signature", signature)
                .POST(BodyPublishers.ofString(body)).build();
        HttpResponse<String> response = http.send(request, BodyHandlers.ofString());
        return new Res(response.statusCode(), json.readTree(response.body().isEmpty() ? "null" : response.body()), response.headers());
    }

    private static String signDodo(String eventId, long timestamp, String body) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(BillingWebhookKey.RAW.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        mac.update((eventId + "." + timestamp + ".").getBytes(StandardCharsets.UTF_8));
        mac.update(body.getBytes(StandardCharsets.UTF_8));
        return "v1," + Base64.getEncoder().encodeToString(mac.doFinal());
    }

    private static String signIapkit(String timestamp, String body) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(BillingWebhookKey.IAPKIT_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        mac.update((timestamp + ".").getBytes(StandardCharsets.UTF_8));
        mac.update(body.getBytes(StandardCharsets.UTF_8));
        return "v1=" + HexFormat.of().formatHex(mac.doFinal());
    }

    /** Small mutable wrapper so test timestamps stay consistent between body and signature. */
    private static final class DodoTime {
        final Instant value;
        final long epochSecond;

        private DodoTime(Instant value) {
            this.value = value;
            this.epochSecond = value.getEpochSecond();
        }

        static DodoTime now() {
            return new DodoTime(Instant.now());
        }

        DodoTime plusSeconds(long seconds) {
            return new DodoTime(value.plusSeconds(seconds));
        }

        DodoTime minusSeconds(long seconds) {
            return new DodoTime(value.minusSeconds(seconds));
        }

        DodoTime plusMonths(long months) {
            return new DodoTime(value.atOffset(java.time.ZoneOffset.UTC).plusMonths(months).toInstant());
        }

        @Override
        public String toString() {
            return value.toString();
        }
    }
}
