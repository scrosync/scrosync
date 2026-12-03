package com.streamsync.integrations;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.Map;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

/** RestClient for user-configured servers: bounded timeouts, no redirects to other hosts. */
final class Http {

    private Http() {}

    static RestClient client(String baseUrl, Map<String, String> headers) {
        var jdk = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).followRedirects(HttpClient.Redirect.NEVER).build();
        var factory = new JdkClientHttpRequestFactory(jdk);
        factory.setReadTimeout(Duration.ofSeconds(60));
        return RestClient.builder().requestFactory(factory).baseUrl(baseUrl)
                .defaultHeaders(h -> headers.forEach(h::set)).defaultHeader("Accept", "application/json").build();
    }
}
