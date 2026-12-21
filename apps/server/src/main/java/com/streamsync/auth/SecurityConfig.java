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

    /** Tauri's bundled webview origins: tauri://localhost on macOS/Linux, http://tauri.localhost on Windows. */
    private static final List<String> TAURI_ORIGINS = List.of("tauri://localhost", "http://tauri.localhost");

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

    /**
     * The desktop app's bundled webview calls the API cross-origin, so its origins are always allowed.
     * Extra origins (Expo dev server) come from streamsync.cors.allowed-origins; production web is same-origin.
     */
    @Bean
    CorsConfigurationSource corsConfigurationSource(@Value("${streamsync.cors.allowed-origins:}") List<String> origins) {
        var source = new UrlBasedCorsConfigurationSource();
        var allowed = new java.util.ArrayList<>(origins);
        for (var origin : TAURI_ORIGINS) if (!allowed.contains(origin)) allowed.add(origin);
        var config = new CorsConfiguration();
        config.setAllowedOrigins(allowed);
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE"));
        config.setAllowedHeaders(List.of("*"));
        config.setAllowCredentials(true);
        source.registerCorsConfiguration("/api/**", config);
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
