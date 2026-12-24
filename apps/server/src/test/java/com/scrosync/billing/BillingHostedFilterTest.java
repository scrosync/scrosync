package com.scrosync.billing;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class BillingHostedFilterTest {

    @Test
    void selfHostedReturnsNotFoundForTheWholeBillingSurfaceAndAllowsEverythingElse() throws Exception {
        var filter = new BillingHostedFilter(settings(false));
        var request = request("GET", "/api/v1/billing/status");
        var response = new MockHttpServletResponse();
        var chain = new MockFilterChain();
        filter.doFilter(request, response, chain);
        assertThat(response.getStatus()).isEqualTo(404);
        assertThat(response.getContentAsString()).contains("NOT_FOUND");
        assertThat(chain.getRequest()).isNull();

        request = request("POST", "/api/v1/billing/webhook/dodo");
        response = new MockHttpServletResponse();
        chain = new MockFilterChain();
        filter.doFilter(request, response, chain);
        assertThat(response.getStatus()).isEqualTo(404);

        request = request("GET", "/api/v1/account");
        response = new MockHttpServletResponse();
        chain = new MockFilterChain();
        filter.doFilter(request, response, chain);
        assertThat(chain.getRequest()).isNotNull();
    }

    @Test
    void hostedLetsBillingRequestsThrough() throws Exception {
        var filter = new BillingHostedFilter(settings(true));
        var request = request("GET", "/api/v1/billing/status");
        var response = new MockHttpServletResponse();
        var chain = new MockFilterChain();
        filter.doFilter(request, response, chain);
        assertThat(chain.getRequest()).isNotNull();
    }

    @Test
    void anEncodedPathIsTheSamePath() throws Exception {
        var request = request("POST", "/api/v1/billing/webhook/dodo");
        request.setRequestURI("/api/v1/%62illing/webhook/dodo");
        var response = new MockHttpServletResponse();
        new BillingHostedFilter(settings(false)).doFilter(request, response, new MockFilterChain());
        assertThat(response.getStatus()).isEqualTo(404);
    }

    private static MockHttpServletRequest request(String method, String path) {
        var request = new MockHttpServletRequest(method, path);
        request.setServletPath(path);
        return request;
    }

    private static BillingSettings settings(boolean hosted) {
        return new BillingSettings(hosted, 7, "https://app.example", "key", "whsec_AAAA", "https://live.dodopayments.com",
                "pdt_m", "pdt_a", "pdt_l", "https://kit.openiap.dev", "openiap-kit_sk_test", "webhook-secret",
                "dev.scrosync.hosted.monthly", "dev.scrosync.hosted.lifetime", true);
    }
}
