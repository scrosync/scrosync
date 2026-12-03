package com.streamsync.auth;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jose.jwk.source.ImmutableJWKSet;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;
import org.springframework.security.oauth2.server.resource.web.BearerTokenResolver;
import org.springframework.security.oauth2.server.resource.web.DefaultBearerTokenResolver;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

@Configuration(proxyBeanMethods = false)
class SecurityConfig {

    @Bean
    SecurityFilterChain api(HttpSecurity http) throws Exception {
        return http
                // Stateless bearer API; the web refresh cookie is SameSite=Strict and scoped to /api/v1/auth.
                .csrf(AbstractHttpConfigurer::disable)
                .cors(Customizer.withDefaults())
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(a -> a
                        // Token-in-path or integration-token endpoints authenticate in their controllers.
                        .requestMatchers("/api/v1/auth/**", "/error", "/api/v1/integrations/webhook/**", "/api/v1/scrobble/**", "/stremio/**").permitAll()
                        .anyRequest().authenticated())
                .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()).bearerTokenResolver(bearerResolver()))
                .build();
    }

    /** Scrobble bearer tokens are usually integration tokens, not JWTs; the controller checks both. */
    private static BearerTokenResolver bearerResolver() {
        var standard = new DefaultBearerTokenResolver();
        return request -> request.getRequestURI().startsWith("/api/v1/scrobble/") ? null : standard.resolve(request);
    }

    /** Only needed when the web app is served from another origin (Expo dev server). Production serves it same-origin. */
    @Bean
    CorsConfigurationSource corsConfigurationSource(@Value("${streamsync.cors.allowed-origins:}") List<String> origins) {
        var source = new UrlBasedCorsConfigurationSource();
        if (!origins.isEmpty()) {
            var config = new CorsConfiguration();
            config.setAllowedOrigins(origins);
            config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE"));
            config.setAllowedHeaders(List.of("*"));
            config.setAllowCredentials(true);
            source.registerCorsConfiguration("/api/**", config);
        }
        // Stremio clients (web.stremio.com, desktop shells) fetch addon resources cross-origin without credentials.
        var stremio = new CorsConfiguration();
        stremio.addAllowedOrigin("*");
        stremio.setAllowedMethods(List.of("GET", "OPTIONS"));
        stremio.addAllowedHeader("*");
        source.registerCorsConfiguration("/stremio/**", stremio);
        return source;
    }

    // shortcut: signing key is generated per process, so a restart only forces clients through /refresh
    // (refresh tokens live in the DB). Load a persistent key before running more than one instance.
    @Bean
    RSAKey jwtSigningKey() throws JOSEException {
        return new RSAKeyGenerator(2048).keyIDFromThumbprint(true).generate();
    }

    @Bean
    JwtEncoder jwtEncoder(RSAKey key) {
        return new NimbusJwtEncoder(new ImmutableJWKSet<>(new JWKSet(key)));
    }

    @Bean
    JwtDecoder jwtDecoder(RSAKey key) throws JOSEException {
        return NimbusJwtDecoder.withPublicKey(key.toRSAPublicKey()).build();
    }

    @Bean
    PasswordEncoder passwordEncoder() {
        return Argon2PasswordEncoder.defaultsForSpringSecurity_v5_8();
    }
}
