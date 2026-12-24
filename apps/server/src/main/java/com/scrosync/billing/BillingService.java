package com.scrosync.billing;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.scrosync.ApiException;
import com.scrosync.crypto.UserDataKeyService;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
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

    private record Row(UUID userId, String provider, String providerCustomerId, String providerSubscriptionId,
                       String plan, String status, OffsetDateTime currentPeriodEnd, boolean cancelAtPeriodEnd,
                       OffsetDateTime lastEventAt) {}

    private record StoredEmail(String plain, byte[] encrypted) {}

    private record SubscriptionState(String status, OffsetDateTime periodEnd, boolean cancelAtPeriodEnd) {}

    private record ProviderReply(int status, JsonNode body, long retryAfterMs) {}

    private record Entitlements(boolean ok, List<String> productIds, OffsetDateTime matchingExpiry, Long retryAfterMs) {}

    private static final long DEFAULT_RETRY_MS = 30_000L;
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
        Row row = findRow(userId).orElse(null);
        if (row == null) {
            OffsetDateTime created = db.sql("SELECT created_at FROM users WHERE id = :id")
                    .param("id", userId).query(OffsetDateTime.class).optional().orElse(null);
            OffsetDateTime trialEnd = created == null ? null : created.plusDays(settings.trialDays());
            boolean trialing = trialEnd != null && now.isBefore(trialEnd);
            return new Status(true, trialing, trialing ? "TRIALING" : "EXPIRED", null, null,
                    trialEnd, null, false, false, false);
        }
        boolean lifetime = "lifetime".equals(row.plan());
        boolean active = switch (row.status()) {
            case "active" -> lifetime || row.currentPeriodEnd() == null || row.currentPeriodEnd().isAfter(now);
            case "past_due" -> row.currentPeriodEnd() == null || row.currentPeriodEnd().isAfter(now);
            default -> false;
        };
        String state;
        if (active) {
            state = lifetime ? "LIFETIME" : row.status().toUpperCase(Locale.ROOT);
        } else {
            state = switch (row.status()) {
                case "on_hold" -> "ON_HOLD";
                case "paused" -> "PAUSED";
                case "cancelled" -> "CANCELLED";
                default -> "EXPIRED";
            };
        }
        boolean canManage = "DODO".equals(row.provider())
                && row.providerCustomerId() != null && !row.providerCustomerId().isBlank();
        return new Status(true, active, state, row.plan(), row.provider(), null, row.currentPeriodEnd(),
                row.cancelAtPeriodEnd(), canManage, lifetime && active);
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
        Status current = status(userId);
        if (current.lifetime()) throw new ApiException(HttpStatus.CONFLICT, "ALREADY_LIFETIME");
        String productId = settings.dodoProductId(plan);
        if (settings.dodoApiKey().isBlank() || productId.isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_UNAVAILABLE");
        }
        Row row = findRow(userId).orElse(null);
        String email = accountEmail(userId);
        if (email == null || email.isBlank()) throw new ApiException(HttpStatus.CONFLICT, "ACCOUNT_EMAIL_MISSING");

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("product_cart", List.of(Map.of("product_id", productId, "quantity", 1)));
        if (row != null && row.providerCustomerId() != null && !row.providerCustomerId().isBlank()) {
            body.put("customer", Map.of("customer_id", row.providerCustomerId()));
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

        JsonNode response = postDodo("/checkouts", body);
        String url = text(response, "checkout_url");
        if (url == null || url.isBlank()) throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        return new Redirect(url);
    }

    public Redirect portal(UUID userId) {
        requireHosted();
        Row row = findRow(userId).orElse(null);
        if (row == null || !"DODO".equals(row.provider()) || row.providerCustomerId() == null || row.providerCustomerId().isBlank()) {
            throw new ApiException(HttpStatus.CONFLICT, "NO_BILLING_ACCOUNT");
        }
        if (settings.dodoApiKey().isBlank()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_UNAVAILABLE");
        String path = "/customers/" + URLEncoder.encode(row.providerCustomerId(), StandardCharsets.UTF_8)
                + "/customer-portal/session";
        Map<String, Object> body = new LinkedHashMap<>();
        if (!settings.appUrl().isBlank()) {
            path += "?return_url=" + URLEncoder.encode(settings.appUrl() + "/billing", StandardCharsets.UTF_8);
        }
        JsonNode response = postDodo(path, body);
        String url = text(response, "link");
        if (url == null || url.isBlank()) throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        return new Redirect(url);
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

        String metadataUserId = text(object(data, "metadata"), "user_id");
        String customerId = text(object(data, "customer"), "customer_id");
        String plan = dodoPlan(data);

        if ("payment.succeeded".equals(type)) {
            // One-time lifetime purchase. Subscription payments are driven by subscription.* events.
            UUID userId = uuid(metadataUserId);
            if (userId != null && "lifetime".equals(plan) && !paysForSubscription(data)) {
                upsert(userId, "DODO", customerId, null, "lifetime", "active", null, false, eventAt);
            }
            return true;
        }
        if ("refund.succeeded".equals(type) || "dispute.lost".equals(type)) {
            UUID userId = uuid(metadataUserId);
            if (userId != null && "lifetime".equals(normalPlan(text(object(data, "metadata"), "plan")))) {
                upsert(userId, "DODO", customerId, null, "lifetime", "expired", eventAt, false, eventAt);
            }
            return true;
        }
        if (!type.startsWith("subscription.")) return true;

        String subscriptionId = text(data, "subscription_id");
        UUID userId = uuid(metadataUserId);
        if (userId == null && subscriptionId != null) {
            userId = userForSubscription("DODO", subscriptionId).orElse(null);
        }
        if (userId == null) return true;
        if (plan == null) {
            Row existing = findRow(userId).orElse(null);
            if (existing != null && ("monthly".equals(existing.plan()) || "annual".equals(existing.plan()))) {
                plan = existing.plan();
            }
        }
        if (!"monthly".equals(plan) && !"annual".equals(plan)) return true;

        SubscriptionState state = resolveDodoSubscription(type, data, eventAt);
        if (state == null) return true;
        upsert(userId, "DODO", customerId, subscriptionId, plan, state.status(), state.periodEnd(),
                state.cancelAtPeriodEnd(), eventAt);
        return true;
    }

    /**
     * The plan that was paid for. The product decides, because a customer can put any metadata on a static payment
     * link. Metadata counts only when Dodo names no product at all.
     */
    private String dodoPlan(JsonNode data) {
        String productId = firstNonBlank(text(data, "product_id"), text(data.path("product_cart").path(0), "product_id"));
        if (productId != null && !productId.isBlank()) return settings.dodoPlanForProduct(productId);
        return normalPlan(text(object(data, "metadata"), "plan"));
    }

    /** One payment can start several subscriptions; Dodo then fills only the list. */
    private static boolean paysForSubscription(JsonNode data) {
        return text(data, "subscription_id") != null || !data.path("subscription_ids").isEmpty() || text(data, "charge_type") != null;
    }

    private SubscriptionState resolveDodoSubscription(String type, JsonNode data, OffsetDateTime eventAt) {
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
                return new SubscriptionState("on_hold", nextBilling, false);
            case "subscription.paused":
                return new SubscriptionState("paused", nextBilling, false);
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

    private SubscriptionState mapRawSubscriptionStatus(String status, OffsetDateTime nextBilling, OffsetDateTime pastDueEnd,
                                                       boolean cancelNext, OffsetDateTime eventAt) {
        String s = status == null ? "active" : status.toLowerCase(Locale.ROOT);
        return switch (s) {
            case "active" -> new SubscriptionState("active", nextBilling, cancelNext);
            case "past_due" -> new SubscriptionState("past_due", pastDueEnd != null ? pastDueEnd : nextBilling, cancelNext);
            case "on_hold" -> new SubscriptionState("on_hold", nextBilling, false);
            case "paused" -> new SubscriptionState("paused", nextBilling, false);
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
        if (settings.iapkitSecretKey().isBlank()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_UNAVAILABLE");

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
        if (verifyReply.status() < 200 || verifyReply.status() >= 300 || verifyReply.body() == null) {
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
        if (bindReply.status() < 200 || bindReply.status() >= 300 || bindReply.body() == null) {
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
            Row ownerRow = rowByProviderSubscription(provider, purchaseKey).orElse(null);
            if (ownerRow != null && !ownerRow.userId().equals(userId)) {
                return new Confirmation("ownership_conflict", null, true, null);
            }
            boolean already = ownerRow != null && "lifetime".equals(ownerRow.plan()) && "active".equals(ownerRow.status())
                    && ownerRow.userId().equals(userId);
            if (ownerRow == null || !ownerRow.userId().equals(userId)) {
                upsert(userId, provider, null, purchaseKey, "lifetime", "active", null, false, now);
            }
            return new Confirmation("entitled", null, already, null);
        }

        if (!linked) {
            return new Confirmation("verification_delayed", null, null, DEFAULT_RETRY_MS);
        }
        String envScope = settings.iapkitAcceptSandbox() ? "all" : "production";
        Entitlements entitlements = fetchEntitlements(userId, envScope, productId);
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
        String subscriptionIdentity = firstNonBlank(originalTransactionId, transactionId);
        String providerSubscriptionId = sha256Hex(normalizedStore + "|sub|"
                + firstNonBlank(subscriptionIdentity, purchaseToken));
        Row ownerRow = rowByProviderSubscription(provider, providerSubscriptionId).orElse(null);
        if (ownerRow != null && !ownerRow.userId().equals(userId)) {
            return new Confirmation("ownership_conflict", null, true, null);
        }
        boolean already = ownerRow != null && ownerRow.userId().equals(userId) && "active".equals(ownerRow.status())
                && ownerRow.currentPeriodEnd() != null && ownerRow.currentPeriodEnd().isAfter(now);
        upsert(userId, provider, null, providerSubscriptionId, "monthly", "active", expiresAt, false, now);
        return new Confirmation("entitled", null, already || "already_bound".equals(bindReason), null);
    }

    private Entitlements fetchEntitlements(UUID userId, String environmentScope, String productId) {
        String path = "/v2/subscriptions/entitlements?userId=" + URLEncoder.encode(userId.toString(), StandardCharsets.UTF_8)
                + "&environment=" + URLEncoder.encode(environmentScope, StandardCharsets.UTF_8);
        ProviderReply reply = callIapkit("GET", path, null);
        if (reply.status() == 429 || reply.status() == 503) {
            return new Entitlements(false, List.of(), null, reportRetry(reply.retryAfterMs()));
        }
        if (reply.status() < 200 || reply.status() >= 300 || reply.body() == null) {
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
        JsonNode subscriptions = body.get("subscriptions");
        if (subscriptions != null && subscriptions.isArray()) {
            for (JsonNode sub : subscriptions) {
                String id = text(sub, "productId");
                if (!productId.equals(id)) continue;
                OffsetDateTime candidate = fromEpochMillis(longValue(sub, "expiresAt"));
                if (candidate == null) candidate = fromEpochMillis(longValue(sub, "expirationAt"));
                if (candidate != null && (expiry == null || candidate.isAfter(expiry))) expiry = candidate;
            }
        }
        return new Entitlements(true, ids, expiry, null);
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
        UUID userId = uuid(text(event, "userId"));
        if (userId == null) return true;
        String productId = text(event, "productId");
        String plan = settings.iapkitPlanForProduct(productId);
        if (plan == null || !"monthly".equals(plan)) return true;
        String store = text(event, "store");
        String provider = "apple".equalsIgnoreCase(store) ? "APPLE" : "google".equalsIgnoreCase(store) ? "GOOGLE" : null;
        if (provider == null) return true;
        String environment = text(event, "environment");
        if ("sandbox".equalsIgnoreCase(environment) && !settings.iapkitAcceptSandbox()) return true;
        OffsetDateTime eventAt = fromEpochMillis(longValue(event, "occurredAt"));
        if (eventAt == null) eventAt = fromEpochMillis(longValue(event, "processedAt"));
        if (eventAt == null) eventAt = OffsetDateTime.now();

        JsonNode subscription = object(event, "subscription");
        String providerSubscriptionId = sha256Hex(store.toLowerCase(Locale.ROOT) + "|sub|"
                + firstNonBlank(text(event, "originalTransactionId"),
                firstNonBlank(text(event, "transactionId"), text(event, "purchaseToken"))));
        // The event stream carries no purchase token; use the existing row's id when we already have one.
        Row existingForUser = findRow(userId).orElse(null);
        if (existingForUser != null && existingForUser.providerSubscriptionId() != null
                && existingForUser.provider().equals(provider)) {
            providerSubscriptionId = existingForUser.providerSubscriptionId();
        } else if (existingForUser == null
                && (text(event, "originalTransactionId") == null || text(event, "originalTransactionId").isBlank())
                && (text(event, "transactionId") == null || text(event, "transactionId").isBlank())) {
            providerSubscriptionId = null;
        }

        if (subscription != null) {
            boolean active = bool(subscription, "active");
            OffsetDateTime expiresAt = fromEpochMillis(longValue(subscription, "expiresAt"));
            if (active && expiresAt != null && !eventAt.isBefore(expiresAt)) active = false;
            boolean willRenew = !subscription.has("willRenew") || bool(subscription, "willRenew");
            boolean cancelAtPeriodEnd = active && (!willRenew || "subscription.canceled".equals(eventType));
            String status = active ? "active" : "expired";
            OffsetDateTime periodEnd = expiresAt != null ? expiresAt : (active ? null : eventAt);
            upsert(userId, provider, null, providerSubscriptionId, plan, status, periodEnd, cancelAtPeriodEnd, eventAt);
            return true;
        }

        // Sparse lifecycle / entitlement events: expired/revoked/refunded are terminal here; grants re-read IAPKit.
        if (eventType.equals("entitlement.revoked") || eventType.equals("subscription.expired")
                || eventType.equals("subscription.revoked") || eventType.equals("subscription.refunded")
                || eventType.equals("subscription.paused") || eventType.equals("subscription.entered_billing_retry")) {
            upsert(userId, provider, null, providerSubscriptionId, plan, "expired", eventAt, false, eventAt);
            return true;
        }
        String envScope = settings.iapkitAcceptSandbox() ? "all" : "production";
        Entitlements entitlements = fetchEntitlements(userId, envScope, productId);
        if (!entitlements.ok()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BILLING_PROVIDER_UNAVAILABLE");
        if (!entitlements.productIds().contains(productId)) {
            if (eventType.equals("entitlement.granted") || eventType.startsWith("subscription.")) {
                upsert(userId, provider, null, providerSubscriptionId, plan, "expired", eventAt, false, eventAt);
            }
            return true;
        }
        OffsetDateTime expiresAt = entitlements.matchingExpiry();
        boolean cancelAtPeriodEnd = eventType.equals("subscription.canceled");
        upsert(userId, provider, null, providerSubscriptionId, plan, "active", expiresAt, cancelAtPeriodEnd, eventAt);
        return true;
    }

    // ------------------------------------------------------------------ persistence

    private void upsert(UUID userId, String provider, String customerId, String subscriptionId, String plan,
                        String status, OffsetDateTime periodEnd, boolean cancelAtPeriodEnd, OffsetDateTime eventAt) {
        db.sql("""
                        INSERT INTO billing_accounts (user_id, provider, provider_customer_id, provider_subscription_id,
                            plan, status, current_period_end, cancel_at_period_end, last_event_at, updated_at)
                        VALUES (:user, :provider, :customer, :subscription, :plan, :status, :periodEnd, :cancel, :eventAt, now())
                        ON CONFLICT (user_id) DO UPDATE SET
                            provider = EXCLUDED.provider,
                            provider_customer_id = COALESCE(EXCLUDED.provider_customer_id, billing_accounts.provider_customer_id),
                            provider_subscription_id = COALESCE(EXCLUDED.provider_subscription_id, billing_accounts.provider_subscription_id),
                            plan = EXCLUDED.plan,
                            status = EXCLUDED.status,
                            current_period_end = EXCLUDED.current_period_end,
                            cancel_at_period_end = EXCLUDED.cancel_at_period_end,
                            last_event_at = EXCLUDED.last_event_at,
                            updated_at = now()
                        WHERE (billing_accounts.last_event_at IS NULL OR EXCLUDED.last_event_at >= billing_accounts.last_event_at
                               OR (EXCLUDED.plan = 'lifetime' AND EXCLUDED.status = 'active'))
                          AND NOT (billing_accounts.plan = 'lifetime'
                                   AND billing_accounts.status = 'active' AND EXCLUDED.plan <> 'lifetime')
                        """)
                .param("user", userId).param("provider", provider).param("customer", customerId)
                .param("subscription", subscriptionId).param("plan", plan).param("status", status)
                .param("periodEnd", periodEnd).param("cancel", cancelAtPeriodEnd).param("eventAt", eventAt)
                .update();
    }

    private boolean recordEvent(String eventId, String type) {
        if (eventId == null || eventId.isBlank()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PAYLOAD");
        return db.sql("INSERT INTO billing_events (event_id, event_type) VALUES (:id, :type) ON CONFLICT (event_id) DO NOTHING")
                .param("id", eventId).param("type", type).update() == 1;
    }

    private Optional<Row> findRow(UUID userId) {
        return db.sql("""
                        SELECT user_id, provider, provider_customer_id, provider_subscription_id, plan, status,
                               current_period_end, cancel_at_period_end, last_event_at
                        FROM billing_accounts WHERE user_id = :user
                        """)
                .param("user", userId)
                .query((rs, row) -> new Row(
                        rs.getObject("user_id", UUID.class), rs.getString("provider"),
                        rs.getString("provider_customer_id"), rs.getString("provider_subscription_id"),
                        rs.getString("plan"), rs.getString("status"),
                        rs.getObject("current_period_end", OffsetDateTime.class),
                        rs.getBoolean("cancel_at_period_end"),
                        rs.getObject("last_event_at", OffsetDateTime.class))).optional();
    }

    private Optional<Row> rowByProviderSubscription(String provider, String subscriptionId) {
        return db.sql("""
                        SELECT user_id, provider, provider_customer_id, provider_subscription_id, plan, status,
                               current_period_end, cancel_at_period_end, last_event_at
                        FROM billing_accounts WHERE provider = :provider AND provider_subscription_id = :subscription
                        """)
                .param("provider", provider).param("subscription", subscriptionId)
                .query((rs, row) -> new Row(
                        rs.getObject("user_id", UUID.class), rs.getString("provider"),
                        rs.getString("provider_customer_id"), rs.getString("provider_subscription_id"),
                        rs.getString("plan"), rs.getString("status"),
                        rs.getObject("current_period_end", OffsetDateTime.class),
                        rs.getBoolean("cancel_at_period_end"),
                        rs.getObject("last_event_at", OffsetDateTime.class))).optional();
    }

    private Optional<UUID> userForSubscription(String provider, String subscriptionId) {
        return db.sql("SELECT user_id FROM billing_accounts WHERE provider = :provider AND provider_subscription_id = :sub")
                .param("provider", provider).param("sub", subscriptionId)
                .query(UUID.class).optional();
    }

    private String accountEmail(UUID userId) {
        // Decrypt after the query: it needs a database connection of its own.
        return db.sql("SELECT email, email_encrypted FROM users WHERE id = :id")
                .param("id", userId)
                .query((rs, row) -> new StoredEmail(rs.getString("email"), rs.getBytes("email_encrypted"))).optional()
                .map(e -> e.encrypted() != null ? dataKeys.decryptEmail(userId, e.encrypted()) : e.plain()).orElse(null);
    }

    // ------------------------------------------------------------------ outbound HTTP

    private JsonNode postDodo(String path, Object body) {
        try {
            String payload = json.writeValueAsString(body);
            HttpRequest request = HttpRequest.newBuilder(URI.create(settings.dodoBaseUrl() + path))
                    .timeout(Duration.ofSeconds(20))
                    .header("Authorization", "Bearer " + settings.dodoApiKey())
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(payload))
                    .build();
            HttpResponse<String> response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() < 200 || response.statusCode() >= 300) {
                throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
            }
            String text = response.body();
            if (text == null || text.isBlank()) throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
            return json.readTree(text);
        } catch (IOException e) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
    }

    private ProviderReply callIapkit(String method, String path, Object body) {
        try {
            HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(settings.iapkitBaseUrl() + path))
                    .timeout(Duration.ofSeconds(20))
                    .header("Authorization", "Bearer " + settings.iapkitSecretKey())
                    .header("Accept", "application/json");
            if (body != null) {
                builder.header("Content-Type", "application/json")
                        .method(method, HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
            } else {
                builder.method(method, HttpRequest.BodyPublishers.noBody());
            }
            HttpResponse<String> response = HTTP.send(builder.build(), HttpResponse.BodyHandlers.ofString());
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
            return new ProviderReply(response.statusCode(), parsed, retryAfter);
        } catch (IOException e) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(HttpStatus.BAD_GATEWAY, "BILLING_PROVIDER_ERROR");
        }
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
