package com.scrosync.billing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.scrosync.billing.BillingService.Purchase;
import com.scrosync.billing.BillingService.SubscriptionState;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Plan and status rules without a database: who has access, what is paid for, and what may be bought. */
class BillingRulesTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-01-31T12:00:00Z");
    private static final JsonMapper JSON = new JsonMapper();

    @ParameterizedTest
    @CsvSource({
            // provider, plan, status, days until the period ends, cancelling, access, renews
            "DODO,   monthly,  active,     1, false, true,  true",
            "DODO,   monthly,  active,    -2, false, true,  true",
            "DODO,   annual,   active,    -3, false, false, false",
            "DODO,   monthly,  active,     1, true,  true,  false",
            "DODO,   monthly,  active,    -1, true,  false, false",
            "DODO,   monthly,  past_due,   1, false, true,  true",
            "DODO,   monthly,  past_due,  -1, false, false, false",
            "DODO,   monthly,  on_hold,    1, false, false, true",
            "DODO,   monthly,  on_hold,    1, true,  false, false",
            "DODO,   monthly,  paused,     1, false, false, true",
            "DODO,   monthly,  cancelled,  1, false, false, false",
            "DODO,   lifetime, active,    -9, false, true,  false",
            "DODO,   lifetime, expired,   -9, false, false, false",
            "APPLE,  monthly,  active,     1, false, true,  true",
            "APPLE,  monthly,  active,    -1, false, false, false",
            "GOOGLE, monthly,  active,    -1, false, false, false",
    })
    void accessAndRenewal(String provider, String plan, String status, int days, boolean cancelling, boolean access, boolean renews) {
        Purchase p = purchase(provider, plan, status, days, cancelling);
        assertThat(BillingService.grantsAccess(p, NOW)).isEqualTo(access);
        assertThat(BillingService.renews(p, NOW)).isEqualTo(renews);
    }

    @Test
    void theBestPurchaseDecides() {
        Purchase lifetime = purchase("DODO", "lifetime", "active", 0, false);
        Purchase annual = purchase("DODO", "annual", "active", 300, false);
        Purchase apple = purchase("APPLE", "monthly", "active", 20, false);
        Purchase onHold = purchase("DODO", "monthly", "on_hold", 400, false);
        Purchase ended = purchase("GOOGLE", "monthly", "expired", 500, false);
        assertThat(BillingService.best(List.of(ended, onHold, apple, annual, lifetime), NOW)).isSameAs(lifetime);
        assertThat(BillingService.best(List.of(ended, onHold, apple, annual), NOW)).isSameAs(annual);
        assertThat(BillingService.best(List.of(ended, onHold, apple), NOW)).isSameAs(apple);
        // The page must show the plan that charges, not the longer one that was cancelled.
        Purchase cancelledAnnual = purchase("DODO", "annual", "active", 300, true);
        assertThat(BillingService.best(List.of(cancelledAnnual, apple), NOW)).isSameAs(apple);
        assertThat(BillingService.best(List.of(cancelledAnnual, onHold), NOW)).isSameAs(cancelledAnnual);
        assertThat(BillingService.best(List.of(ended, onHold), NOW)).isSameAs(onHold);
        assertThat(BillingService.best(List.of(), NOW)).isNull();
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', nullValues = "-", value = {
            "{'product_id':'pdt_m','metadata':{'plan':'lifetime'}}                    | monthly",
            "{'product_cart':[{'product_id':'pdt_l'}],'metadata':{'plan':'monthly'}}  | lifetime",
            "{'product_cart':[{'product_id':'pdt_other'}],'metadata':{'plan':'lifetime'}} | -",
            "{'metadata':{'plan':'lifetime'},'total_amount':0}                        | -",
            "{'product_cart':[],'metadata':{'plan':'free'}}                           | -",
    })
    void theProductDecidesThePlan(String data, String plan) {
        assertThat(service("whsec_x", "secret").dodoPlan(json(data))).isEqualTo(plan);
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
            "{'payment_id':'pay_1','subscription_id':null,'subscription_ids':[]} | false",
            "{'payment_id':'pay_1','subscription_id':'sub_1'}                    | true",
            "{'payment_id':'pay_1','subscription_ids':['sub_1','sub_2']}         | true",
    })
    void subscriptionPaymentsAreNotOneTimePayments(String data, boolean expected) {
        assertThat(BillingService.paysForSubscription(json(data))).isEqualTo(expected);
    }

    @ParameterizedTest
    @CsvSource(nullValues = "-", value = {
            // event, status in the event, set to end, stored status, stored as ending
            "subscription.active,       active,    false, active,    false",
            "subscription.plan_changed, active,    false, active,    false",
            "subscription.updated,      active,    true,  active,    true",
            "subscription.cancelled,    cancelled, true,  active,    true",
            "subscription.cancelled,    cancelled, false, cancelled, false",
            "subscription.on_hold,      on_hold,   true,  on_hold,   true",
            "subscription.updated,      paused,    false, paused,    false",
            "subscription.expired,      expired,   false, expired,   false",
            "subscription.failed,       failed,    false, -,         false",
            "subscription.updated,      failed,    false, -,         false",
            "subscription.updated,      pending,   false, -,         false",
    })
    void subscriptionEvents(String type, String raw, boolean ending, String status, boolean storedAsEnding) {
        JsonNode data = json("{'status':'%s','cancel_at_next_billing_date':%s,'next_billing_date':'2026-02-28T12:00:00Z'}".formatted(raw, ending));
        SubscriptionState state = BillingService.resolveDodoSubscription(type, data, NOW);
        if (status == null) {
            assertThat(state).isNull();
        } else {
            assertThat(state.status()).isEqualTo(status);
            assertThat(state.cancelAtPeriodEnd()).isEqualTo(storedAsEnding);
        }
    }

    @Test
    void nothingIsSoldWhileWebhooksCannotArrive() {
        assertThatThrownBy(() -> service("", "secret").checkout(UUID.randomUUID(), "monthly")).hasMessageContaining("BILLING_UNAVAILABLE");
        assertThatThrownBy(() -> service("whsec_x", "").confirmIap(UUID.randomUUID(), "apple", "token", "app.monthly"))
                .hasMessageContaining("BILLING_UNAVAILABLE");
    }

    private static Purchase purchase(String provider, String plan, String status, int days, boolean cancelling) {
        return new Purchase(UUID.randomUUID(), provider, "id", "cus", plan, status, NOW.plusDays(days), cancelling, NOW);
    }

    private static BillingService service(String dodoWebhookKey, String iapkitWebhookSecret) {
        var settings = new BillingSettings(true, 7, "", "key", dodoWebhookKey, "http://localhost:1", "pdt_m", "pdt_a", "pdt_l",
                "http://localhost:1", "key", iapkitWebhookSecret, "app.monthly", "app.lifetime", false);
        return new BillingService(null, settings, null, JSON);
    }

    private static JsonNode json(String singleQuoted) {
        return JSON.readTree(singleQuoted.replace('\'', '"'));
    }
}
