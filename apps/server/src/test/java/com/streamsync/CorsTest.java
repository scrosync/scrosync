package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;

class CorsTest extends ApiTest {

    private HttpResponse<String> preflight(String origin, String requestMethod) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/v1/sync/pull"))
                .method("OPTIONS", HttpRequest.BodyPublishers.noBody())
                .header("Origin", origin)
                .header("Access-Control-Request-Method", requestMethod)
                .header("Access-Control-Request-Headers", "authorization")
                .build();
        return HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void desktopWebviewOriginsMayCallTheApi() throws Exception {
        for (var origin : new String[] {"tauri://localhost", "http://tauri.localhost"}) {
            var r = preflight(origin, "GET");
            assertThat(r.statusCode()).as(origin + " " + r.body()).isEqualTo(200);
            assertThat(r.headers().firstValue("Access-Control-Allow-Origin")).contains(origin);
            assertThat(r.headers().firstValue("Access-Control-Allow-Credentials")).contains("true");
        }
        var blocked = preflight("https://evil.example", "GET");
        assertThat(blocked.statusCode()).isEqualTo(403);
        assertThat(blocked.headers().firstValue("Access-Control-Allow-Origin")).isEmpty();
    }
}
