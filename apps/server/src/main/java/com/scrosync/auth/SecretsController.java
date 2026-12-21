package com.scrosync.auth;

import com.scrosync.ApiException;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * Generic client-sealed secrets. The server stores only opaque ciphertext and an updated timestamp;
 * encryption keys are derived from the user's passphrase and never leave the device. A null sealed value
 * is a tombstone so deletions propagate across devices.
 */
@RestController
@RequestMapping("/api/v1/account/secrets")
class SecretsController {

    private static final java.util.regex.Pattern NAME = java.util.regex.Pattern.compile("[a-z0-9][a-z0-9._-]{0,63}");

    record Secret(String name, String sealed, OffsetDateTime updatedAt) {}

    record Save(@Size(max = 65536) @Pattern(regexp = "[A-Za-z0-9+/=]+") String sealed) {}

    private final JdbcClient db;

    SecretsController(JdbcClient db) {
        this.db = db;
    }

    @GetMapping
    List<Secret> list(@AuthenticationPrincipal Jwt jwt) {
        return db.sql("SELECT name, sealed, updated_at FROM user_secrets WHERE user_id = :user ORDER BY name")
                .param("user", UUID.fromString(jwt.getSubject()))
                .query((rs, row) -> new Secret(rs.getString("name"), rs.getString("sealed"),
                        rs.getObject("updated_at", OffsetDateTime.class))).list();
    }

    @GetMapping("/{name}")
    Secret get(@AuthenticationPrincipal Jwt jwt, @PathVariable String name) {
        String valid = name(name);
        return db.sql("SELECT name, sealed, updated_at FROM user_secrets WHERE user_id = :user AND name = :name")
                .param("user", UUID.fromString(jwt.getSubject())).param("name", valid)
                .query((rs, row) -> new Secret(rs.getString("name"), rs.getString("sealed"),
                        rs.getObject("updated_at", OffsetDateTime.class)))
                .optional().orElse(new Secret(valid, null, null));
    }

    @PutMapping("/{name}")
    Secret put(@AuthenticationPrincipal Jwt jwt, @PathVariable String name, @Valid @RequestBody Save body) {
        String valid = name(name);
        return db.sql("""
                INSERT INTO user_secrets (user_id, name, sealed, updated_at) VALUES (:user, :name, :sealed, now())
                ON CONFLICT (user_id, name) DO UPDATE SET sealed = EXCLUDED.sealed, updated_at = now()
                RETURNING name, sealed, updated_at
                """).param("user", UUID.fromString(jwt.getSubject())).param("name", valid).param("sealed", body.sealed())
                .query((rs, row) -> new Secret(rs.getString("name"), rs.getString("sealed"),
                        rs.getObject("updated_at", OffsetDateTime.class))).single();
    }

    @DeleteMapping("/{name}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal Jwt jwt, @PathVariable String name) {
        db.sql("DELETE FROM user_secrets WHERE user_id = :user AND name = :name")
                .param("user", UUID.fromString(jwt.getSubject())).param("name", name(name)).update();
    }

    private static String name(String raw) {
        if (!NAME.matcher(raw).matches()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_SECRET_NAME");
        return raw;
    }
}
