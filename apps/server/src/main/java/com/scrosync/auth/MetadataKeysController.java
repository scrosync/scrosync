package com.scrosync.auth;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Syncs client-encrypted metadata API keys (TMDB token). The server cannot decrypt the sealed blob. */
@RestController
@RequestMapping("/api/v1/account/metadata-keys")
class MetadataKeysController {

    record Keys(String sealed, OffsetDateTime updatedAt) {}

    record Save(@Size(max = 16384) @Pattern(regexp = "[A-Za-z0-9+/=]+") String sealed) {}

    private final JdbcClient db;

    MetadataKeysController(JdbcClient db) {
        this.db = db;
    }

    @GetMapping
    Keys get(@AuthenticationPrincipal Jwt jwt) {
        return db.sql("SELECT sealed, updated_at FROM user_metadata_keys WHERE user_id = :user")
                .param("user", UUID.fromString(jwt.getSubject()))
                .query((rs, row) -> new Keys(rs.getString("sealed"), rs.getObject("updated_at", OffsetDateTime.class)))
                .optional()
                .orElse(new Keys(null, null));
    }

    @PutMapping
    Keys put(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody Save body) {
        UUID user = UUID.fromString(jwt.getSubject());
        String sealed = body.sealed() == null || body.sealed().isBlank() ? null : body.sealed();
        return db.sql("""
                INSERT INTO user_metadata_keys (user_id, sealed, updated_at) VALUES (:user, :sealed, now())
                ON CONFLICT (user_id) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = now()
                RETURNING sealed, updated_at
                """).param("user", user).param("sealed", sealed)
                .query((rs, row) -> new Keys(rs.getString("sealed"), rs.getObject("updated_at", OffsetDateTime.class))).single();
    }
}
