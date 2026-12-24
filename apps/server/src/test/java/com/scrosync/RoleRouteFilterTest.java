package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.TreeSet;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

class RoleRouteFilterTest extends ApiTest {

    @Autowired
    RequestMappingHandlerMapping requestMappingHandlerMapping;

    private static boolean serves(String role, String path) {
        var chain = new MockFilterChain();
        try {
            new RoleRouteFilter(role).doFilter(new MockHttpServletRequest("GET", path), new MockHttpServletResponse(), chain);
        } catch (Exception e) {
            throw new AssertionError(e);
        }
        return chain.getRequest() != null;
    }

    @Test
    void everyRouteBelongsToExactlyOneRole() {
        var paths = new TreeSet<String>();
        requestMappingHandlerMapping.getHandlerMethods().keySet().forEach(m -> paths.addAll(m.getPatternValues()));
        paths.removeIf(p -> !p.startsWith("/api/") && !p.startsWith("/stremio"));
        assertThat(paths).hasSizeGreaterThan(30);
        for (String path : paths) {
            assertThat(Stream.of("CORE", "WORKER").filter(role -> serves(role, path))).as(path).hasSize(1);
        }
    }
}
