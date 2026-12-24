package com.scrosync.billing;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.scrosync.ApiException;
import com.scrosync.crypto.UserDataKeyService;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Hosted plan checkout, webhooks, customer portal and entitlements. Never used on self-hosted deployments. */
@Service
public class BillingService {

    public record Status(boolean hosted, boolean hasAccess, String state, String plan, String provider,
                         OffsetDateTime trialEndsAt, OffsetDateTime currentPeriodEnd, boolean cancelAtPeriodEnd,
                         boolean canManageBilling, boolean lifetime) {}

    public record Redirect(String url) {}

    /** Mirrors the OpenIAP purchase-flow PurchaseConfirmation shape consumed by expo-iap. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Confirmation(String status, String reason, Boolean alreadyGranted, Long retryAfterMs) {}

    /** One purchase: a subscription, or a lifetime payment. A user can have several. */
    record Purchase(UUID userId, String provider, String id, String customerId, String plan, String status,
                    OffsetDateTime currentPeriodEnd, boolean cancelAtPeriodEnd, OffsetDateTime lastEventAt) {

        boolean lifetime() {
            return "lifetime".equals(plan);
        }
    }

    private record StoredEmail(String plain, byte[] encrypted) {}

    record SubscriptionState(String status, OffsetDateTime periodEnd, boolean cancelAtPeriodEnd) {}

    /** Status 0: the provider could not be reached or took too long. */
    private record ProviderReply(int status, JsonNode body, long retryAfterMs) {

        boolean ok() {
            return status >= 200 && status < 300;
        }
    }

    private record Entitlements(boolean ok, List<String> productIds, OffsetDateTime matchingExpiry, Boolean willRenew,
                                Long retryAfterMs) {}

    private static final Logger log = LoggerFactory.getLogger(BillingService.class);
    private static final int PROVIDER_TIMEOUT_SECONDS = 20;
    private static final long DEFAULT_RETRY_MS = 30_000L;
    private static final int RENEWAL_GRACE_DAYS = 3;
    /** Subscription statuses that can never charge again. */
    private static final Set<String> ENDED = Set.of("cancelled", "expired", "failed");
    /** Prefix in billing_events for payment ids whose money went back. */
    private static final String REFUNDED = "refunded:";
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    private final JdbcClient db;
    private final BillingSettings settings;
    private final UserDataKeyService dataKeys;
    private final JsonMapper json;

    BillingService(JdbcClient db, BillingSettings settings, UserDataKeyService dataKeys, JsonMapper json) {
        this.db = db;
        this.settings = settings;
        this.dataKeys = dataKeys;
        this.json = json;
    }

    public Status status(UUID userId) {
        if (!settings.hosted()) {
            return new Status(false, true, "SELF_HOSTED", null, null, null, null, false, false, false);
        }
        OffsetDateTime now = OffsetDateTime.now();
        List<Purchase> purchases = purchases(userId);
        Purchase best = best(purchases, now);
        if (best == null) {
            OffsetDateTime created = db.sql("SELECT created_at FROM users WHERE id = :id")
                    .param("id", userId).query(OffsetDateTime.class).optional().orElse(null);
            OffsetDateTime trialEnd = created == null ? null : created.plusDays(settings.trialDays());
            boolean trialing = trialEnd != null && now.isBefore(trialEnd);
            return new Status(true, trialing, trialing ? "TRIALING" : "EXPIRED", null, null,
                    trialEnd, null, false, false, false);
        }
        boolean active = grantsAccess(best, now);
        String state;
        if (active) {
            state = best.lifetime() ? "LIFETIME" : best.status().toUpperCase(Locale.ROOT);
        } else {
            state = switch (best.status()) {
                case "on_hold" -> "ON_HOLD";
                case "paused" -> "PAUSED";
                case "cancelled" -> "CANCELLED";
                default -> "EXPIRED";
            };
        }
        return new Status(true, active, state, best.plan(), best.provider(), null, best.currentPeriodEnd(),
                best.cancelAtPeriodEnd(), dodoCustomer(purchases, now) != null, best.lifetime() && active);
    }

    static boolean grantsAccess(Purchase p, OffsetDateTime now) {
        if (!p.status().equals("active") && !p.status().equals("past_due")) return false;
        if (p.lifetime() || p.currentPeriodEnd() == null) return true;
        // The renewal event comes after the billing date, up to three days for UPI. Store dates already include grace.
        boolean renewing = p.provider().equals("DODO") && p.status().equals("active") && !p.cancelAtPeriodEnd();
        return p.currentPeriodEnd().plusDays(renewing ? RENEWAL_GRACE_DAYS : 0).isAfter(now);
    }

    /** The purchase that decides access: lifetime, then the longest paid one, then one the user can still repair. */
    static Purchase best(List<Purchase> purchases, OffsetDateTime now) {
        return purchases.stream().min(Comparator
                .comparingInt((Purchase p) -> grantsAccess(p, now) ? (p.lifetime() ? 0 : 1) : canRecover(p) ? 2 : 3)
                .thenComparing(Purchase::currentPeriodEnd, Comparator.nullsFirst(Comparator.reverseOrder()))
                .thenComparing(Purchase::lastEventAt, Comparator.reverseOrder())).orElse(null);
    }

    private static boolean canRecover(Purchase p) {
        return p.status().equals("on_hold") || p.status().equals("paused");
    }

    /** Can charge again without a new checkout. That includes a failed or paused plan: a retry or resume charges it. */
    static boolean renews(Purchase p, OffsetDateTime now) {
        return !p.lifetime() && !p.cancelAtPeriodEnd() && (grantsAccess(p, now) || canRecover(p));
    }

    /** The web customer whose portal helps most: a plan that can still charge comes before a finished one. */
    private static String dodoCustomer(List<Purchase> purchases, OffsetDateTime now) {
        return purchases.stream().filter(p -> p.provider().equals("DODO") && p.customerId() != null && !p.customerId().isBlank())
                .min(Comparator.comparing((Purchase p) -> p.lifetime() || !(grantsAccess(p, now) || canRecover(p)))
                        .thenComparing(Purchase::lastEventAt, Comparator.reverseOrder()))
                .map(Purchase::customerId).orElse(null);
    }

    /** Server-side gate for hosted data endpoints and integration tokens. */
    public boolean hasAccess(UUID userId) {
        return !settings.hosted() || status(userId).hasAccess();
    }

    public Redirect checkout(UUID userId, String plan) {
        requireHosted();
        if (plan == null || !(plan.equals("monthly") || plan.equals("annual") || plan.equals("lifetime"))) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PLAN");
        }
        String productId = settings.dodoProductId(plan);
        // Without the webhook key a customer would pay and never get the plan.
        if (settings.dodoApiKey().isBlank() || settings.dodoWebhookKey().isBlank() || productId.isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_UNAVAILABLE");
        }
        OffsetDateTime now = OffsetDateTime.now();
        List<Purchase> purchases = purchases(userId);
        if (purchases.stream().anyMatch(p -> p.lifetime() && grantsAccess(p, now))) {
            throw new ApiException(HttpStatus.CONFLICT, "ALREADY_LIFETIME");
        }
        if (!plan.equals("lifetime") && purchases.stream().anyMatch(p -> renews(p, now))) {
            throw new ApiException(HttpStatus.CONFLICT, "ALREADY_SUBSCRIBED");
        }
        String email = accountEmail(userId);
        if (email == null || email.isBlank()) throw new ApiException(HttpStatus.CONFLICT, "ACCOUNT_EMAIL_MISSING");

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("product_cart", List.of(Map.of("product_id", productId, "quantity", 1)));
        String customerId = dodoCustomer(purchases, now);
        if (customerId != null) {
            body.put("customer", Map.of("customer_id", customerId));
        } else {
            Map<String, Object> customer = new LinkedHashMap<>();
            customer.put("email", email);
            body.put("customer", customer);
        }
        Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("user_id", userId.toString());
        metadata.put("plan", plan);
        body.put("metadata", metadata);
        if (!settings.appUrl().isBlank()) {
            body.put("return_url", settings.appUrl() + "/billing?checkout=success");
            body.put("cancel_url", settings.appUrl() + "/billing?checkout=cancelled");
        }

        return redirect(callDodo("POST", "/checkouts", body), "checkout_url");
    }

    public Redirect portal(UUID userId) {
        requireHosted();
        String customerId = dodoCustomer(purchases(userId), OffsetDateTime.now());
        if (customerId == null) throw new ApiException(HttpStatus.CONFLICT, "NO_BILLING_ACCOUNT");
        if (settings.dodoApiKey().isBlank()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_UNAVAILABLE");
        String path = "/customers/" + URLEncoder.encode(customerId, StandardCharsets.UTF_8)
                + "/customer-portal/session";
        if (!settings.appUrl().isBlank()) {
            path += "?return_url=" + URLEncoder.encode(settings.appUrl() + "/billing", StandardCharsets.UTF_8);
        }
        return redirect(callDodo("POST", path, Map.of()), "link");
    }

    /**
     * Stops what an account still pays for, before the account is deleted. An exception means that a web plan may
     * still charge, so the account must stay. Safe to repeat: a plan that has already ended counts as stopped.
     */
    public void endPlans(UUID userId) {
        if (!settings.hosted()) return;
        List<Purchase> purchases = purchases(userId);
        for (Purchase p : purchases) {
            if (p.provider().equals("DODO") && !p.lifetime() && !ENDED.contains(p.status())) cancelDodo(p.id());
        }
        // Only the customer can cancel a store plan. IAPKit forgets the account; without an answer the deletion goes on.
        if (purchases.stream().anyMatch(p -> !p.provider().equals("DODO"))) {
            callIapkit("POST", "/v2/subscriptions/user-erasure", Map.of("userId", userId.toString()));
        }
    }

    private void cancelDodo(String subscriptionId) {
        String path = "/subscriptions/" + URLEncoder.encode(subscriptionId, StandardCharsets.UTF_8);
        if (hasEnded(callDodo("PATCH", path, Map.of("status", "cancelled")))) return;
        // Dodo does not document its answer for a subscription that has already ended, so read its status.
        ProviderReply current = callDodo("GET", path, null);
        if (current.status() == 404 || hasEnded(current)) return;
        throw new ApiException(HttpStatus.BAD_GATEWAY, "PLAN_CANCEL_FAILED");
    }

    private static boolean hasEnded(ProviderReply subscription) {
        String status = subscription.ok() ? text(subscription.body(), "status") : null;
        return status != null && ENDED.contains(status.toLowerCase(Locale.ROOT));
    }

    // ------------------------------------------------------------------ Dodo webhooks

    @Transactional
    public boolean processDodoEvent(String eventId, JsonNode event) {
        if (!settings.hosted()) return false;
        String type = text(event, "type");
        if (type == null || type.isBlank()) type = "unknown";
        if (!recordEvent(eventId, type)) return false;
        OffsetDateTime eventAt = instant(text(event, "timestamp"));
        if (eventAt == null) eventAt = OffsetDateTime.now();
        JsonNode data = object(event, "data");
        if (data == null) return true;

        UUID userId = account(text(object(data, "metadata"), "user_id"));
        String customerId = text(object(data, "customer"), "customer_id");
        String paymentId = text(data, "payment_id");
        String plan = dodoPlan(data);

        if ("payment.succeeded".equals(type)) {
            // One-time lifetime purchase. Subscription payments are driven by subscription.* events.
            if (paysForSubscription(data)) return true;
            if (paymentId == null || userId == null || !"lifetime".equals(plan)) {
                log.warn("Dodo payment {} was paid but not applied: {}", paymentId, userId == null ? "no such account" : "not a lifetime product");
            } else {
                boolean refunded = db.sql("SELECT count(*) FROM billing_events WHERE event_id = :id")
                        .param("id", REFUNDED + paymentId).query(Integer.class).single() > 0;
                upsert(userId, "DODO", customerId, paymentId, "lifetime", refunded ? "expired" : "active",
                        refunded ? eventAt : null, false, eventAt);
            }
            return true;
        }
        if ("refund.succeeded".equals(type) || "dispute.lost".equals(type) || "dispute.accepted".equals(type)) {
            // Subscriptions end through their own events, so only a fully refunded lifetime payment matters here.
            if (paymentId == null || bool(data, "is_partial")) return true;
            // Remembered for a payment event that arrives after its refund.
            recordEvent(REFUNDED + paymentId, type);
            db.sql("""
                            UPDATE billing_purchases SET status = 'expired', current_period_end = :at, last_event_at = :at, updated_at = now()
                            WHERE provider = 'DODO' AND plan = 'lifetime'
                              AND (purchase_id = :payment OR (purchase_id LIKE 'account:%' AND customer_id = :customer))
                            """)
                    .param("at", eventAt).param("payment", paymentId).param("customer", customerId).update();
            return true;
        }
        if (!type.startsWith("subscription.")) return true;

        String subscriptionId = text(data, "subscription_id");
        if (subscriptionId == null) return true;
        Purchase known = purchase("DODO", subscriptionId).orElse(null);
        if (known != null) {
            userId = known.userId();
            // A product that left the configuration must not end a subscription that is still paid.
            if (plan == null) plan = known.plan();
        }
        SubscriptionState state = resolveDodoSubscription(type, data, eventAt);
        if (state == null) return true;
        if (userId == null || (!"monthly".equals(plan) && !"annual".equals(plan))) {
            if (state.status().equals("active")) {
                log.warn("Dodo subscription {} is paid but not applied: {}", subscriptionId, userId == null ? "no such account" : "unknown product");
            }
            return true;
        }
        upsert(userId, "DODO", customerId, subscriptionId, plan, state.status(), state.periodEnd(),
                state.cancelAtPeriodEnd(), eventAt);
        return true;
    }

    /**
     * The plan that was paid for. The product decides, because a customer can put any metadata on a static payment
     * link. Metadata counts only when Dodo names no product at all.
     */
    String dodoPlan(JsonNode data) {
        String productId = firstNonBlank(text(data, "product_id"), text(data.path("product_cart").path(0), "product_id"));
        if (productId != null && !productId.isBlank()) return settings.dodoPlanForProduct(productId);
        return normalPlan(text(object(data, "metadata"), "plan"));
    }

    /** One payment can start several subscriptions; Dodo then fills only the list. */
    static boolean paysForSubscription(JsonNode data) {
        return text(data, "subscription_id") != null || !data.path("subscription_ids").isEmpty() || text(data, "charge_type") != null;
    }

    static SubscriptionState resolveDodoSubscription(String type, JsonNode data, OffsetDateTime eventAt) {
        OffsetDateTime nextBilling = instant(text(data, "next_billing_date"));
        OffsetDateTime pastDueEnd = instant(text(data, "past_due_ends_at"));
        boolean cancelNext = bool(data, "cancel_at_next_billing_date");
        String rawStatus = text(data, "status");
        switch (type) {
            case "subscription.active", "subscription.renewed", "subscription.unpaused", "subscription.plan_changed":
                return new SubscriptionState("active", nextBilling, cancelNext);
            case "subscription.past_due":
                return new SubscriptionState("past_due", pastDueEnd != null ? pastDueEnd : nextBilling, cancelNext);
            case "subscription.on_hold":
                return new SubscriptionState("on_hold", nextBilling, cancelNext);
            case "subscription.paused":
                return new SubscriptionState("paused", nextBilling, cancelNext);
            case "subscription.expired":
                return new SubscriptionState("expired", eventAt, false);
            case "subscription.cancelled":
                if (cancelNext && nextBilling != null && nextBilling.isAfter(eventAt)) {
                    return new SubscriptionState("active", nextBilling, true);
                }
                return new SubscriptionState("cancelled", eventAt, false);
            case "subscription.updated":
                return mapRawSubscriptionStatus(rawStatus, nextBilling, pastDueEnd, cancelNext, eventAt);
            default:
                // Includes subscription.failed: the first payment did not go through, so nothing started or ended.
                return null;
        }
    }

    private static SubscriptionState mapRawSubscriptionStatus(String status, OffsetDateTime nextBilling, OffsetDateTime pastDueEnd,
                                                       boolean cancelNext, OffsetDateTime eventAt) {
        String s = status == null ? "active" : status.toLowerCase(Locale.ROOT);
        return switch (s) {
            case "active" -> new SubscriptionState("active", nextBilling, cancelNext);
            case "past_due" -> new SubscriptionState("past_due", pastDueEnd != null ? pastDueEnd : nextBilling, cancelNext);
            case "on_hold" -> new SubscriptionState("on_hold", nextBilling, cancelNext);
            case "paused" -> new SubscriptionState("paused", nextBilling, cancelNext);
            case "cancelled" -> {
                if (cancelNext && nextBilling != null && nextBilling.isAfter(eventAt)) {
                    yield new SubscriptionState("active", nextBilling, true);
                }
                yield new SubscriptionState("cancelled", eventAt, false);
            }
            case "expired" -> new SubscriptionState("expired", eventAt, false);
            // pending and failed: the subscription never started.
            default -> null;
        };
    }

    // ------------------------------------------------------------------ IAPKit (mobile Apple/Google IAP)

    /**
     * Server-confirms one expo-iap purchase. Verifies the receipt with IAPKit, binds it to the signed-in user,
     * and updates the hosted entitlement row. One-time purchases are granted once per store transaction.
     */
    public Confirmation confirmIap(UUID userId, String store, String purchaseToken, String productId) {
        requireHosted();
        String normalizedStore = store == null ? "" : store.trim().toLowerCase(Locale.ROOT);
        if (!normalizedStore.equals("apple") && !normalizedStore.equals("google")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_STORE");
        }
        if (purchaseToken == null || purchaseToken.isBlank()
                || purchaseToken.length() > (normalizedStore.equals("apple") ? 16_000 : 2_000)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PURCHASE_TOKEN");
        }
        String plan = settings.iapkitPlanForProduct(productId);
        if (plan == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PRODUCT");
        // Without the webhook secret a renewal would never reach the account.
        if (settings.iapkitSecretKey().isBlank() || settings.iapkitWebhookSecret().isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_UNAVAILABLE");
        }

        Map<String, Object> verifyBody = new LinkedHashMap<>();
        verifyBody.put("store", normalizedStore);
        if (normalizedStore.equals("apple")) verifyBody.put("jws", purchaseToken);
        else verifyBody.put("purchaseToken", purchaseToken);
        verifyBody.put("expectedProductId", productId);
        verifyBody.put("includeTransactionDetails", true);

        ProviderReply verifyReply = callIapkit("POST", "/v1/purchase/verify", verifyBody);
        if (verifyReply.status() == 429 || verifyReply.status() == 503) {
            return new Confirmation("verification_delayed", null, null, reportRetry(verifyReply.retryAfterMs()));
        }
        if (verifyReply.status() == 400) {
            String code = errorCode(verifyReply.body());
            if ("REPEATED_FAILURE".equals(code) || "INVALID_INPUT".equals(code) || "APP_STORE_INVALID_JWS_FORMAT".equals(code)) {
                return new Confirmation("invalid", code, null, null);
            }
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
        if (!verifyReply.ok() || verifyReply.body() == null) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
        JsonNode verified = verifyReply.body();
        boolean valid = bool(verified, "isValid");
        String state = text(verified, "state");
        String verifiedProductId = text(verified, "productId");
        if (!valid) {
            if ("PENDING".equals(state)) return new Confirmation("store_pending", null, null, null);
            boolean settled = verified.has("finalVerdict") ? bool(verified, "finalVerdict") : !"UNKNOWN".equals(state);
            if (!settled) return new Confirmation("verification_delayed", null, null, DEFAULT_RETRY_MS);
            return new Confirmation("invalid", state, null, null);
        }
        if (!productId.equals(verifiedProductId)) {
            return new Confirmation("invalid", "PRODUCT_MISMATCH", null, null);
        }
        boolean stateAllows = "ENTITLED".equals(state)
                || ("PENDING_ACKNOWLEDGMENT".equals(state) && normalizedStore.equals("google"));
        if (!stateAllows) {
            if ("PENDING".equals(state)) return new Confirmation("store_pending", null, null, null);
            return new Confirmation("invalid", state, null, null);
        }
        String environment = firstNonBlank(text(verified, "commerceEnvironment"), text(verified, "environment"));
        String envLower = environment == null ? "" : environment.toLowerCase(Locale.ROOT);
        if (!envLower.equals("production") && !envLower.equals("sandbox")) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
        if (envLower.equals("sandbox") && !settings.iapkitAcceptSandbox()) {
            return new Confirmation("test_account_restricted", null, null, null);
        }

        // Bind the store transaction to this ScroSync user (selecting the user from the authenticated JWT, never the body).
        Map<String, Object> bindBody = new LinkedHashMap<>();
        bindBody.put("purchaseToken", purchaseToken);
        bindBody.put("userId", userId.toString());
        ProviderReply bindReply = callIapkit("POST", "/v1/subscriptions/bind-user", bindBody);
        if (bindReply.status() == 429 || bindReply.status() == 503) {
            return new Confirmation("verification_delayed", null, null, reportRetry(bindReply.retryAfterMs()));
        }
        if (!bindReply.ok() || bindReply.body() == null) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
        String bindReason = text(bindReply.body(), "reason");
        if ("bound_to_other_user".equals(bindReason)) {
            return new Confirmation("ownership_conflict", null, true, null);
        }
        boolean linked = "bound".equals(bindReason) || "already_bound".equals(bindReason);
        boolean bindRetry = "not_found".equals(bindReason) || "not_bindable".equals(bindReason);
        if (!linked && !bindRetry) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }

        String provider = normalizedStore.equals("apple") ? "APPLE" : "GOOGLE";
        OffsetDateTime now = OffsetDateTime.now();
        String transactionId = text(verified, "transactionId");
        String originalTransactionId = text(verified, "originalTransactionId");

        if ("lifetime".equals(plan)) {
            // One-time purchase: our ledger owns the grant once per store transaction.
            String identity = normalizedStore.equals("google")
                    ? purchaseToken
                    : firstNonBlank(originalTransactionId, firstNonBlank(transactionId, purchaseToken));
            String purchaseKey = sha256Hex(normalizedStore + "|" + identity + "|" + productId);
            Purchase owned = purchase(provider, purchaseKey).orElse(null);
            boolean already = owned != null && "active".equals(owned.status());
            if (!claim(userId, provider, purchaseKey, "lifetime", null, false, now)) {
                return new Confirmation("ownership_conflict", null, true, null);
            }
            return new Confirmation("entitled", null, already, null);
        }

        if (!linked) {
            return new Confirmation("verification_delayed", null, null, DEFAULT_RETRY_MS);
        }
        String envScope = settings.iapkitAcceptSandbox() ? "all" : "production";
        Entitlements entitlements = fetchEntitlements(userId, envScope, normalizedStore, productId);
        if (!entitlements.ok()) {
            return new Confirmation("verification_delayed", null, null, reportRetry(entitlements.retryAfterMs()));
        }
        if (!entitlements.productIds().contains(productId)) {
            return new Confirmation("verification_delayed", null, null, DEFAULT_RETRY_MS);
        }
        OffsetDateTime expiresAt = fromEpochMillis(longValue(verified, "expiresAt"));
        if (expiresAt == null) expiresAt = entitlements.matchingExpiry();
        if (expiresAt == null || !expiresAt.isAfter(now)) {
            return new Confirmation("verification_delayed", null, null, DEFAULT_RETRY_MS);
        }
        String purchaseKey = storeSubscriptionKey(provider, firstNonBlank(originalTransactionId, firstNonBlank(transactionId, purchaseToken)));
        Purchase known = purchase(provider, purchaseKey).or(() -> storeSubscription(userId, provider)).orElse(null);
        boolean already = known != null && known.userId().equals(userId) && "active".equals(known.status())
                && known.currentPeriodEnd() != null && known.currentPeriodEnd().isAfter(now);
        // Without an answer from the store, a cancellation we know about stands until a later period is paid.
        boolean cancelled = entitlements.willRenew() != null ? !entitlements.willRenew()
                : already && known.cancelAtPeriodEnd() && !expiresAt.isAfter(known.currentPeriodEnd());
        if (!claim(userId, provider, purchaseKey, "monthly", expiresAt, cancelled, now)) {
            return new Confirmation("ownership_conflict", null, true, null);
        }
        if (provider.equals("GOOGLE")) {
            // Google's order id is new after every renewal. The row of the earlier order is this same subscription.
            db.sql("DELETE FROM billing_purchases WHERE user_id = :user AND provider = 'GOOGLE' AND plan = 'monthly' AND purchase_id <> :id")
                    .param("user", userId).param("id", purchaseKey).update();
        }
        return new Confirmation("entitled", null, already || "already_bound".equals(bindReason), null);
    }

    /** Stores a verified store purchase. False when it already belongs to another account. */
    private boolean claim(UUID userId, String provider, String purchaseKey, String plan, OffsetDateTime periodEnd,
                          boolean cancelAtPeriodEnd, OffsetDateTime now) {
        upsert(userId, provider, null, purchaseKey, plan, "active", periodEnd, cancelAtPeriodEnd, now);
        return purchase(provider, purchaseKey).map(p -> p.userId().equals(userId)).orElse(false);
    }

    private static String storeSubscriptionKey(String provider, String transaction) {
        return sha256Hex(provider.toLowerCase(Locale.ROOT) + "|sub|" + transaction);
    }

    /** The newest subscription this user has in one store. */
    private Optional<Purchase> storeSubscription(UUID userId, String provider) {
        return purchases(userId).stream().filter(p -> p.provider().equals(provider) && !p.lifetime())
                .max(Comparator.comparing(Purchase::lastEventAt));
    }

    private Entitlements fetchEntitlements(UUID userId, String environmentScope, String store, String productId) {
        String path = "/v2/subscriptions/entitlements?userId=" + URLEncoder.encode(userId.toString(), StandardCharsets.UTF_8)
                + "&environment=" + URLEncoder.encode(environmentScope, StandardCharsets.UTF_8);
        ProviderReply reply = callIapkit("GET", path, null);
        if (reply.status() == 429 || reply.status() == 503) {
            return new Entitlements(false, List.of(), null, null, reportRetry(reply.retryAfterMs()));
        }
        if (!reply.ok() || reply.body() == null) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
        JsonNode body = reply.body();
        String scope = text(body, "environmentScope");
        if (scope == null || !scope.equals(environmentScope)) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
        List<String> ids = new ArrayList<>();
        JsonNode productIds = body.get("productIds");
        if (productIds != null && productIds.isArray()) {
            for (JsonNode id : productIds) if (id.isString()) ids.add(id.asString());
        }
        OffsetDateTime expiry = null;
        Boolean willRenew = null;
        JsonNode subscriptions = body.get("subscriptions");
        if (subscriptions != null && subscriptions.isArray()) {
            for (JsonNode sub : subscriptions) {
                String id = text(sub, "productId");
                // Both stores can use the same product id.
                if (!productId.equals(id) || (sub.has("store") && !store.equals(text(sub, "store")))) continue;
                OffsetDateTime candidate = fromEpochMillis(longValue(sub, "expiresAt"));
                if (candidate == null) candidate = fromEpochMillis(longValue(sub, "expirationAt"));
                if (candidate != null && (expiry == null || candidate.isAfter(expiry))) {
                    expiry = candidate;
                    willRenew = sub.has("willRenew") ? bool(sub, "willRenew") : null;
                }
            }
        }
        return new Entitlements(true, ids, expiry, willRenew, null);
    }

    /**
     * Applies signed IAPKit commerce events (renewals, refunds, cancellations, expirations) to the entitlement row.
     * Events are deduplicated on eventId and ordered by occurredAt; unbound or other-project events are ignored.
     */
    @Transactional
    public boolean processIapkitEvent(JsonNode event) {
        if (!settings.hosted()) return false;
        String version = text(event, "eventVersion");
        if (version == null || !version.startsWith("1.")) return true;
        String eventId = text(event, "eventId");
        String eventType = text(event, "eventType");
        if (eventId == null || eventId.isBlank()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PAYLOAD");
        if (eventType == null) eventType = "unknown";
        if (!recordEvent("iapkit:" + eventId, eventType)) return false;
        // A purchase that no account has confirmed yet names no user: the app confirms it.
        if (uuid(text(event, "userId")) == null) return true;
        UUID userId = account(text(event, "userId"));
        String plan = settings.iapkitPlanForProduct(text(event, "productId"));
        if (userId == null || plan == null) {
            if (bool(object(event, "subscription"), "active")) {
                log.warn("Store event {} is paid but not applied: {}", eventId, userId == null ? "no such account" : "unknown product");
            }
            return true;
        }
        // shortcut: a refunded store lifetime purchase keeps access, handle it once OpenIAP has a one-time refund event.
        if (!"monthly".equals(plan)) return true;
        String store = text(event, "store");
        String provider = "apple".equalsIgnoreCase(store) ? "APPLE" : "google".equalsIgnoreCase(store) ? "GOOGLE" : null;
        if (provider == null) return true;
        String environment = text(event, "environment");
        if ("sandbox".equalsIgnoreCase(environment) && !settings.iapkitAcceptSandbox()) return true;
        OffsetDateTime eventAt = fromEpochMillis(longValue(event, "occurredAt"));
        if (eventAt == null) eventAt = fromEpochMillis(longValue(event, "processedAt"));
        if (eventAt == null) eventAt = OffsetDateTime.now();

        JsonNode subscription = object(event, "subscription");
        String originalTransactionId = text(event, "originalTransactionId");
        String purchaseKey;
        if (provider.equals("APPLE") && originalTransactionId != null && !originalTransactionId.isBlank()) {
            // Apple keeps this id for the life of a subscription, so it tells two subscriptions of one user apart.
            purchaseKey = storeSubscriptionKey(provider, originalTransactionId);
        } else {
            // Other ids change at a renewal or are missing: the event is about the subscription we already know.
            Purchase known = storeSubscription(userId, provider).orElse(null);
            String transaction = firstNonBlank(originalTransactionId, text(event, "transactionId"));
            if (known != null) purchaseKey = known.id();
            else if (transaction != null && !transaction.isBlank()) purchaseKey = storeSubscriptionKey(provider, transaction);
            // Never confirmed here and not identifiable: the app confirms the purchase itself.
            else return true;
        }

        if (subscription != null) {
            boolean active = bool(subscription, "active");
            OffsetDateTime expiresAt = fromEpochMillis(longValue(subscription, "expiresAt"));
            if (active && expiresAt != null && !eventAt.isBefore(expiresAt)) active = false;
            boolean willRenew = !subscription.has("willRenew") || bool(subscription, "willRenew");
            boolean cancelAtPeriodEnd = active && (!willRenew || "subscription.canceled".equals(eventType));
            String status = active ? "active" : "expired";
            OffsetDateTime periodEnd = expiresAt != null ? expiresAt : (active ? null : eventAt);
            upsert(userId, provider, null, purchaseKey, plan, status, periodEnd, cancelAtPeriodEnd, eventAt);
            return true;
        }

        // Without a snapshot only an end is certain. A grant without one waits for the app to confirm the purchase.
        if (eventType.equals("entitlement.revoked") || eventType.equals("subscription.expired")
                || eventType.equals("subscription.revoked") || eventType.equals("subscription.refunded")
                || eventType.equals("subscription.paused") || eventType.equals("subscription.entered_billing_retry")) {
            upsert(userId, provider, null, purchaseKey, plan, "expired", eventAt, false, eventAt);
        }
        return true;
    }

    // ------------------------------------------------------------------ persistence

    /** Applies one event to one purchase. Older events and other accounts change nothing. */
    private void upsert(UUID userId, String provider, String customerId, String purchaseId, String plan,
                        String status, OffsetDateTime periodEnd, boolean cancelAtPeriodEnd, OffsetDateTime eventAt) {
        db.sql("""
                        INSERT INTO billing_purchases (user_id, provider, customer_id, purchase_id, plan, status,
                            current_period_end, cancel_at_period_end, last_event_at)
                        VALUES (:user, :provider, :customer, :purchase, :plan, :status, :periodEnd, :cancel, :eventAt)
                        ON CONFLICT (provider, purchase_id) DO UPDATE SET
                            customer_id = COALESCE(EXCLUDED.customer_id, billing_purchases.customer_id),
                            plan = EXCLUDED.plan,
                            status = EXCLUDED.status,
                            current_period_end = EXCLUDED.current_period_end,
                            cancel_at_period_end = EXCLUDED.cancel_at_period_end,
                            last_event_at = EXCLUDED.last_event_at,
                            updated_at = now()
                        WHERE billing_purchases.user_id = EXCLUDED.user_id
                          AND EXCLUDED.last_event_at >= billing_purchases.last_event_at
                        """)
                .param("user", userId).param("provider", provider).param("customer", customerId)
                .param("purchase", purchaseId).param("plan", plan).param("status", status)
                .param("periodEnd", periodEnd).param("cancel", cancelAtPeriodEnd).param("eventAt", eventAt)
                .update();
    }

    private boolean recordEvent(String eventId, String type) {
        if (eventId == null || eventId.isBlank()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PAYLOAD");
        return db.sql("INSERT INTO billing_events (event_id, event_type) VALUES (:id, :type) ON CONFLICT (event_id) DO NOTHING")
                .param("id", eventId).param("type", type).update() == 1;
    }

    /** The account a provider event names, or null when there is none, for example after it was deleted. */
    private UUID account(String userId) {
        UUID id = uuid(userId);
        return id == null ? null : db.sql("SELECT id FROM users WHERE id = :id").param("id", id).query(UUID.class).optional().orElse(null);
    }

    private List<Purchase> purchases(UUID userId) {
        return db.sql("SELECT * FROM billing_purchases WHERE user_id = :user").param("user", userId)
                .query(BillingService::purchase).list();
    }

    private Optional<Purchase> purchase(String provider, String id) {
        return db.sql("SELECT * FROM billing_purchases WHERE provider = :provider AND purchase_id = :id")
                .param("provider", provider).param("id", id).query(BillingService::purchase).optional();
    }

    private static Purchase purchase(ResultSet rs, int row) throws SQLException {
        return new Purchase(rs.getObject("user_id", UUID.class), rs.getString("provider"), rs.getString("purchase_id"),
                rs.getString("customer_id"), rs.getString("plan"), rs.getString("status"),
                rs.getObject("current_period_end", OffsetDateTime.class), rs.getBoolean("cancel_at_period_end"),
                rs.getObject("last_event_at", OffsetDateTime.class));
    }

    private String accountEmail(UUID userId) {
        // Decrypt after the query: it needs a database connection of its own.
        return db.sql("SELECT email, email_encrypted FROM users WHERE id = :id")
                .param("id", userId)
                .query((rs, row) -> new StoredEmail(rs.getString("email"), rs.getBytes("email_encrypted"))).optional()
                .map(e -> e.encrypted() != null ? dataKeys.decryptEmail(userId, e.encrypted()) : e.plain()).orElse(null);
    }

    // ------------------------------------------------------------------ outbound HTTP

    private ProviderReply callDodo(String method, String path, Object body) {
        return call(settings.dodoBaseUrl(), settings.dodoApiKey(), method, path, body);
    }

    private ProviderReply callIapkit(String method, String path, Object body) {
        return call(settings.iapkitBaseUrl(), settings.iapkitSecretKey(), method, path, body);
    }

    private ProviderReply call(String baseUrl, String key, String method, String path, Object body) {
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl + path))
                .header("Authorization", "Bearer " + key)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                        : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)))
                .build();
        // Provider ids name a customer, so they stay out of the log.
        String endpoint = method + " " + request.uri().getPath().replaceAll("[^/]*_[^/]*", "*");
        CompletableFuture<HttpResponse<String>> exchange = HTTP.sendAsync(request, HttpResponse.BodyHandlers.ofString());
        HttpResponse<String> response;
        try {
            // HttpRequest.timeout ends with the headers, so a body that stops half way would block for good.
            response = exchange.get(PROVIDER_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (ExecutionException | TimeoutException | InterruptedException e) {
            exchange.cancel(true);
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            log.warn("{} got no answer: {}", endpoint, (e.getCause() == null ? e : e.getCause()).getClass().getSimpleName());
            return new ProviderReply(0, null, DEFAULT_RETRY_MS);
        }
        JsonNode parsed = null;
        if (response.body() != null && !response.body().isBlank()) {
            try {
                parsed = json.readTree(response.body());
            } catch (RuntimeException ignored) {
                parsed = null;
            }
        }
        long retryAfter = DEFAULT_RETRY_MS;
        String retryHeader = response.headers().firstValue("Retry-After").orElse(null);
        if (retryHeader != null) {
            try {
                long seconds = Long.parseLong(retryHeader.trim());
                if (seconds > 0) retryAfter = seconds * 1000L;
            } catch (NumberFormatException ignored) {
                // keep default
            }
        }
        ProviderReply reply = new ProviderReply(response.statusCode(), parsed, retryAfter);
        if (!reply.ok()) log.warn("{} answered {}", endpoint, reply.status());
        return reply;
    }

    /** The hosted page a provider answers with. */
    private static Redirect redirect(ProviderReply reply, String field) {
        String url = reply.ok() ? text(reply.body(), field) : null;
        if (url == null || url.isBlank()) throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        return new Redirect(url);
    }

    private void requireHosted() {
        if (!settings.hosted()) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
    }

    // ------------------------------------------------------------------ small JSON/time helpers

    private static JsonNode object(JsonNode node, String field) {
        if (node == null || !node.isObject()) return null;
        JsonNode value = node.get(field);
        return value != null && value.isObject() ? value : null;
    }

    private static String text(JsonNode node, String field) {
        if (node == null || !node.isObject()) return null;
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asString();
    }

    private static boolean bool(JsonNode node, String field) {
        if (node == null || !node.isObject()) return false;
        JsonNode value = node.get(field);
        return value != null && !value.isNull() && value.asBoolean();
    }

    private static long longValue(JsonNode node, String field) {
        if (node == null || !node.isObject()) return 0L;
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? 0L : value.asLong();
    }

    private static String errorCode(JsonNode body) {
        if (body == null || !body.isObject()) return null;
        JsonNode errors = body.get("errors");
        if (errors != null && errors.isArray() && !errors.isEmpty()) {
            String code = text(errors.get(0), "code");
            if (code != null) return code;
        }
        return firstNonBlank(text(body, "code"), text(body, "error"));
    }

    private static OffsetDateTime instant(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            return OffsetDateTime.parse(value);
        } catch (DateTimeParseException e) {
            try {
                return Instant.parse(value).atOffset(ZoneOffset.UTC);
            } catch (DateTimeParseException ignored) {
                return null;
            }
        }
    }

    private static OffsetDateTime fromEpochMillis(long millis) {
        return millis <= 0 ? null : Instant.ofEpochMilli(millis).atOffset(ZoneOffset.UTC);
    }

    private static UUID uuid(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            return UUID.fromString(value.trim());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String normalPlan(String plan) {
        if (plan == null) return null;
        String p = plan.trim().toLowerCase(Locale.ROOT);
        return p.equals("monthly") || p.equals("annual") || p.equals("lifetime") ? p : null;
    }

    private static String firstNonBlank(String a, String b) {
        return a != null && !a.isBlank() ? a : b;
    }

    private static long reportRetry(Long value) {
        return value == null || value <= 0 ? DEFAULT_RETRY_MS : value;
    }

    private static String sha256Hex(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
