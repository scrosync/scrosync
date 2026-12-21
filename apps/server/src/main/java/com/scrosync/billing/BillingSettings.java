package com.scrosync.billing;

import java.util.Locale;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Billing is off unless the deployment explicitly runs hosted (SCROSYNC_HOSTED=true). */
@Component
class BillingSettings {

    private final boolean hosted;
    private final int trialDays;
    private final String appUrl;

    private final String dodoApiKey;
    private final String dodoWebhookKey;
    private final String dodoBaseUrl;
    private final String dodoProductMonthly;
    private final String dodoProductAnnual;
    private final String dodoProductLifetime;

    private final String iapkitBaseUrl;
    private final String iapkitSecretKey;
    private final String iapkitWebhookSecret;
    private final String iapkitProductMonthly;
    private final String iapkitProductLifetime;
    private final boolean iapkitAcceptSandbox;

    BillingSettings(
            @Value("${scrosync.hosted:false}") boolean hosted,
            @Value("${scrosync.billing.trial-days:7}") int trialDays,
            @Value("${scrosync.app-url:}") String appUrl,
            @Value("${scrosync.billing.dodo.api-key:}") String dodoApiKey,
            @Value("${scrosync.billing.dodo.webhook-key:}") String dodoWebhookKey,
            @Value("${scrosync.billing.dodo.base-url:https://live.dodopayments.com}") String dodoBaseUrl,
            @Value("${scrosync.billing.dodo.product-monthly:}") String dodoProductMonthly,
            @Value("${scrosync.billing.dodo.product-annual:}") String dodoProductAnnual,
            @Value("${scrosync.billing.dodo.product-lifetime:}") String dodoProductLifetime,
            @Value("${scrosync.billing.iapkit.base-url:https://kit.openiap.dev}") String iapkitBaseUrl,
            @Value("${scrosync.billing.iapkit.secret-key:}") String iapkitSecretKey,
            @Value("${scrosync.billing.iapkit.webhook-secret:}") String iapkitWebhookSecret,
            @Value("${scrosync.billing.iapkit.product-monthly:}") String iapkitProductMonthly,
            @Value("${scrosync.billing.iapkit.product-lifetime:}") String iapkitProductLifetime,
            @Value("${scrosync.billing.iapkit.accept-sandbox:false}") boolean iapkitAcceptSandbox) {
        this.hosted = hosted;
        this.trialDays = Math.max(0, trialDays);
        this.appUrl = trimTrailingSlash(appUrl);
        this.dodoApiKey = nullToEmpty(dodoApiKey).trim();
        this.dodoWebhookKey = nullToEmpty(dodoWebhookKey).trim();
        this.dodoBaseUrl = trimTrailingSlash(dodoBaseUrl == null || dodoBaseUrl.isBlank() ? "https://live.dodopayments.com" : dodoBaseUrl);
        this.dodoProductMonthly = nullToEmpty(dodoProductMonthly).trim();
        this.dodoProductAnnual = nullToEmpty(dodoProductAnnual).trim();
        this.dodoProductLifetime = nullToEmpty(dodoProductLifetime).trim();
        this.iapkitBaseUrl = trimTrailingSlash(iapkitBaseUrl == null || iapkitBaseUrl.isBlank() ? "https://kit.openiap.dev" : iapkitBaseUrl);
        this.iapkitSecretKey = nullToEmpty(iapkitSecretKey).trim();
        this.iapkitWebhookSecret = nullToEmpty(iapkitWebhookSecret).trim();
        this.iapkitProductMonthly = nullToEmpty(iapkitProductMonthly).trim();
        this.iapkitProductLifetime = nullToEmpty(iapkitProductLifetime).trim();
        this.iapkitAcceptSandbox = iapkitAcceptSandbox;
    }

    boolean hosted() {
        return hosted;
    }

    int trialDays() {
        return trialDays;
    }

    String appUrl() {
        return appUrl;
    }

    String dodoApiKey() {
        return dodoApiKey;
    }

    String dodoWebhookKey() {
        return dodoWebhookKey;
    }

    String dodoBaseUrl() {
        return dodoBaseUrl;
    }

    String dodoProductId(String plan) {
        return switch (plan) {
            case "monthly" -> dodoProductMonthly;
            case "annual" -> dodoProductAnnual;
            case "lifetime" -> dodoProductLifetime;
            default -> "";
        };
    }

    String dodoPlanForProduct(String productId) {
        if (productId == null || productId.isBlank()) return null;
        if (productId.equals(dodoProductLifetime)) return "lifetime";
        if (productId.equals(dodoProductAnnual)) return "annual";
        if (productId.equals(dodoProductMonthly)) return "monthly";
        return null;
    }

    String iapkitBaseUrl() {
        return iapkitBaseUrl;
    }

    String iapkitSecretKey() {
        return iapkitSecretKey;
    }

    String iapkitWebhookSecret() {
        return iapkitWebhookSecret;
    }

    boolean iapkitAcceptSandbox() {
        return iapkitAcceptSandbox;
    }

    String iapkitPlanForProduct(String productId) {
        if (productId == null || productId.isBlank()) return null;
        if (productId.equals(iapkitProductLifetime)) return "lifetime";
        if (productId.equals(iapkitProductMonthly)) return "monthly";
        return null;
    }

    String iapkitProductId(String plan) {
        return switch (plan) {
            case "monthly" -> iapkitProductMonthly;
            case "lifetime" -> iapkitProductLifetime;
            default -> "";
        };
    }

    private static String nullToEmpty(String value) {
        return value == null ? "" : value;
    }

    private static String trimTrailingSlash(String value) {
        String v = nullToEmpty(value).trim();
        while (v.endsWith("/")) v = v.substring(0, v.length() - 1);
        return v;
    }
}
