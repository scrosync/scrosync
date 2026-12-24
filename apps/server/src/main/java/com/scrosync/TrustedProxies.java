package com.scrosync;

import java.util.Arrays;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.tomcat.ConfigurableTomcatWebServerFactory;
import org.springframework.boot.tomcat.autoconfigure.TomcatServerProperties;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

/**
 * Proxies with public addresses whose X-Forwarded-* headers count, besides the private ranges Tomcat always trusts.
 * Same format as the Caddyfile, because both read SCROSYNC_TRUSTED_PROXIES: ranges separated by spaces, or private_ranges.
 */
@Component
@Order(-1) // before Spring Boot's own customizer (0) reads the properties
class TrustedProxies implements WebServerFactoryCustomizer<ConfigurableTomcatWebServerFactory> {

    private final TomcatServerProperties tomcat;
    private final String ranges;

    TrustedProxies(TomcatServerProperties tomcat, @Value("${scrosync.trusted-proxies:}") String ranges) {
        this.tomcat = tomcat;
        this.ranges = ranges;
    }

    @Override
    public void customize(ConfigurableTomcatWebServerFactory factory) {
        tomcat.getRemoteip().setTrustedProxies(Arrays.stream(ranges.split("[\\s,]+"))
                .filter(range -> !range.isEmpty() && !range.equals("private_ranges"))
                .map(range -> range.contains("/") ? range : range + (range.contains(":") ? "/128" : "/32"))
                .collect(Collectors.joining(",")));
    }
}
