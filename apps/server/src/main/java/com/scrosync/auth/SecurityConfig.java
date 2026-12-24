package com.scrosync.auth;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import java.security.KeyFactory;
import java.security.interfaces.RSAPrivateCrtKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.RSAPublicKeySpec;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jose.jwk.source.ImmutableJWKSet;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtValidators;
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
                        .requestMatchers("/healthz", "/api/v1/auth/**", "/error", "/api/v1/integrations/webhook/**", "/api/v1/scrobble/**", "/stremio/**",
                                "/api/v1/billing/webhook/**").permitAll()
                        .anyRequest().authenticated())
                .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()).bearerTokenResolver(bearerResolver()))
                .build();
    }

    /**
     * Scrobble bearer tokens are usually integration tokens, not JWTs; the controller checks both.
     * /auth endpoints never need the access token, and an expired one must not stop refresh or sign-out.
     */
    private static BearerTokenResolver bearerResolver() {
        var standard = new DefaultBearerTokenResolver();
        return request -> request.getServletPath().startsWith("/api/v1/scrobble/") || request.getServletPath().startsWith("/api/v1/auth/")
                ? null : standard.resolve(request);
    }

    /** Only needed when the web app is served from another origin (Expo dev server). Production serves it same-origin. */
    @Bean
    CorsConfigurationSource corsConfigurationSource(@Value("${scrosync.cors.allowed-origins:}") List<String> origins) {
        var source = new UrlBasedCorsConfigurationSource();
        if (!origins.isEmpty()) {
            var config = new CorsConfiguration();
            config.setAllowedOrigins(origins);
            config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE"));
            config.setAllowedHeaders(List.of("*"));
            config.setAllowCredentials(true);
            source.registerCorsConfiguration("/api/**", config);
        }
        // A proxy may not forward the public port. Origin equal to Host is the same site whatever the port.
        return request -> sameSite(request) ? null : source.getCorsConfiguration(request);
    }

    private static boolean sameSite(HttpServletRequest request) {
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        String host = request.getHeader(HttpHeaders.HOST);
        return origin != null && host != null && origin.replaceFirst("^https?://", "").equalsIgnoreCase(host);
    }

    /**
     * Use SCROSYNC_JWT_KEY (RSA private key PEM) for multi-instance/worker deployments and stable sessions
     * across restarts. Without it a fresh key is generated per process.
     */
    @Bean
    RSAKey jwtSigningKey(@Value("${scrosync.jwt-key:}") String pem,
                         @Value("${scrosync.jwt-key-base64:}") String pemBase64) throws JOSEException {
        String material = pemBase64 != null && !pemBase64.isBlank()
                ? new String(java.util.Base64.getDecoder().decode(pemBase64.trim()), java.nio.charset.StandardCharsets.UTF_8)
                : pem == null ? "" : pem.replace("\\n", "\n");
        if (!material.isBlank()) return parseRsaPem(material);
        return new RSAKeyGenerator(2048).keyIDFromThumbprint(true).generate();
    }

    /** Parse a PKCS#8 RSA private key PEM without BouncyCastle (native-image friendly). */
    private static RSAKey parseRsaPem(String pem) throws JOSEException {
        try {
            String body = pem.replace("-----BEGIN PRIVATE KEY-----", "")
                    .replace("-----END PRIVATE KEY-----", "")
                    .replace("-----BEGIN RSA PRIVATE KEY-----", "")
                    .replace("-----END RSA PRIVATE KEY-----", "")
                    .replaceAll("\\s", "");
            var privateKey = KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(java.util.Base64.getDecoder().decode(body)));
            if (!(privateKey instanceof RSAPrivateCrtKey rsa)) throw new IllegalStateException("scrosync.jwt-key must be an RSA private key");
            var publicKey = KeyFactory.getInstance("RSA").generatePublic(new RSAPublicKeySpec(rsa.getModulus(), rsa.getPublicExponent()));
            return new RSAKey.Builder((java.security.interfaces.RSAPublicKey) publicKey)
                    .privateKey(privateKey).keyIDFromThumbprint().build();
        } catch (java.security.GeneralSecurityException | IllegalArgumentException e) {
            throw new IllegalStateException("scrosync.jwt-key is not a valid PKCS#8 RSA private key PEM", e);
        }
    }

    @Bean
    JwtEncoder jwtEncoder(RSAKey key) {
        return new NimbusJwtEncoder(new ImmutableJWKSet<>(new JWKSet(key)));
    }

    @Bean
    JwtDecoder jwtDecoder(RSAKey key, PasswordChanges changes) throws JOSEException {
        var decoder = NimbusJwtDecoder.withPublicKey(key.toRSAPublicKey()).build();
        decoder.setJwtValidator(JwtValidators.createDefaultWithValidators(List.of(changes)));
        return decoder;
    }

    @Bean
    PasswordEncoder passwordEncoder() {
        return Argon2PasswordEncoder.defaultsForSpringSecurity_v5_8();
    }
}
