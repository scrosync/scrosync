package com.scrosync.integrations;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.Map;
import java.util.function.Consumer;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRequest;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.client.ClientHttpRequestExecution;
import org.springframework.http.client.ClientHttpRequestInterceptor;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * RestClient for media servers, Stremio and trackers: bounded time and size, no redirects to other hosts. A client is
 * made for one sync, so its totals bound that whole sync.
 */
public final class Http {

    private static final long MAX_RESPONSE_BYTES = 32L * 1024 * 1024;
    /** For servers whose address a user typed. They answer in pages of at most a few MB, and parsed JSON needs many times its size. */
    private static final long MAX_USER_SERVER_RESPONSE_BYTES = 8L * 1024 * 1024;
    private static final long MAX_TOTAL_BYTES = 256L * 1024 * 1024;
    /** Shorter than the claim in ConnectionService, so a run always ends before another one may start. */
    private static final Duration MAX_DURATION = Duration.ofMinutes(20);
    private static final int MAX_WAITS = 5;
    private static final long MAX_WAIT_SECONDS = 60;

    private static final HttpClient JDK = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NEVER).build();

    private Http() {}

    public static RestClient client(String baseUrl, Map<String, String> headers) {
        return client(baseUrl, headers, uri -> {}, MAX_RESPONSE_BYTES);
    }

    /** For a server whose address a user typed. guard sees the address of every request right before it is sent, and throws to stop it. */
    static RestClient client(String baseUrl, Map<String, String> headers, Consumer<URI> guard) {
        return client(baseUrl, headers, guard, MAX_USER_SERVER_RESPONSE_BYTES);
    }

    private static RestClient client(String baseUrl, Map<String, String> headers, Consumer<URI> guard, long maxResponseBytes) {
        var factory = new JdkClientHttpRequestFactory(JDK);
        factory.setReadTimeout(Duration.ofSeconds(60));
        return RestClient.builder().requestFactory(factory).baseUrl(baseUrl).requestInterceptor(new Limits(guard, maxResponseBytes))
                .defaultHeaders(h -> headers.forEach(h::set)).defaultHeader("Accept", "application/json").build();
    }

    /** The same client for a tracker, which allows about one change per second: waits as long as it asks, then sends the request again. */
    static RestClient patient(RestClient client) {
        return client.mutate().requestInterceptor((request, body, execution) -> {
            for (int waits = 0; ; waits++) {
                var response = execution.execute(request, body);
                if (response.getStatusCode().value() != 429 || waits == MAX_WAITS) return response;
                long seconds = retryAfter(response.getHeaders());
                if (seconds > MAX_WAIT_SECONDS) return response;
                response.close();
                try {
                    Thread.sleep(Duration.ofSeconds(Math.max(1, seconds)));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new InterruptedIOException("stopped while waiting for a tracker");
                }
            }
        }).build();
    }

    private static long retryAfter(HttpHeaders headers) {
        try {
            return Long.parseLong(String.valueOf(headers.getFirst("Retry-After")).trim());
        } catch (NumberFormatException e) {
            return 1;
        }
    }

    /** The item with only these fields, so that a whole library fits in memory. */
    static JsonNode only(JsonNode item, String... fields) {
        return item instanceof ObjectNode o ? o.retain(fields) : item;
    }

    private static final class Limits implements ClientHttpRequestInterceptor {

        private final Consumer<URI> guard;
        private final long maxResponseBytes;
        private final long deadline = System.nanoTime() + MAX_DURATION.toNanos();
        private long total;

        Limits(Consumer<URI> guard, long maxResponseBytes) {
            this.guard = guard;
            this.maxResponseBytes = maxResponseBytes;
        }

        @Override
        public ClientHttpResponse intercept(HttpRequest request, byte[] body, ClientHttpRequestExecution execution) throws IOException {
            if (System.nanoTime() - deadline > 0) throw new HttpTimeoutException("the sync took too long");
            guard.accept(request.getURI());
            var response = execution.execute(request, body);
            return new LimitedResponse(response, new LimitedBody(response.getBody()));
        }

        private final class LimitedBody extends FilterInputStream {

            private long read;

            LimitedBody(InputStream in) {
                super(in);
            }

            @Override
            public int read() throws IOException {
                int b = super.read();
                if (b >= 0) count(1);
                return b;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                int n = super.read(b, off, len);
                if (n > 0) count(n);
                return n;
            }

            private void count(int n) throws IOException {
                read += n;
                total += n;
                if (!tooLarge()) return;
                // Stops the transfer now: closing the response would first read an endless answer to its end.
                in.close();
                throw new IOException("the answer is too large");
            }

            private boolean tooLarge() {
                return read > maxResponseBytes || total > MAX_TOTAL_BYTES;
            }
        }
    }

    private record LimitedResponse(ClientHttpResponse response, InputStream body) implements ClientHttpResponse {

        @Override
        public HttpStatusCode getStatusCode() throws IOException {
            return response.getStatusCode();
        }

        @Override
        public String getStatusText() throws IOException {
            return response.getStatusText();
        }

        @Override
        public HttpHeaders getHeaders() {
            return response.getHeaders();
        }

        @Override
        public InputStream getBody() {
            return body;
        }

        @Override
        public void close() {
            response.close();
        }
    }
}
