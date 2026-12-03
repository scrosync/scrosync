package com.streamsync.auth;

import com.streamsync.sync.SyncService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/account")
class AccountController {

    /** e2eeSalt seeds the client's Argon2id passphrase KDF; the server never sees the passphrase or key. */
    record Account(UUID id, String email, String privacyMode, byte[] e2eeSalt) {}

    record PrivacyChange(@NotNull @Pattern(regexp = "HYBRID|E2EE") String privacyMode, @Size(min = 16, max = 64) byte[] e2eeSalt) {}

    private final JdbcClient db;
    private final SyncService sync;

    AccountController(JdbcClient db, SyncService sync) {
        this.db = db;
        this.sync = sync;
    }

    @GetMapping
    Account get(@AuthenticationPrincipal Jwt jwt) {
        return db.sql("SELECT id, email, privacy_mode, e2ee_salt FROM users WHERE id = :id")
                .param("id", UUID.fromString(jwt.getSubject())).query(Account.class).single();
    }

    @PutMapping("/privacy")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void changePrivacy(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody PrivacyChange c) {
        sync.changePrivacyMode(UUID.fromString(jwt.getSubject()), c.privacyMode(), c.e2eeSalt());
    }
}
