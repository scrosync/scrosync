package com.scrosync.auth;

import com.scrosync.crypto.UserDataKeyService;
import com.scrosync.sync.SyncService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import jakarta.validation.constraints.NotBlank;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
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

    private record Stored(String email, byte[] encrypted, String privacyMode, byte[] e2eeSalt) {}

    record PrivacyChange(@NotNull @Pattern(regexp = "HYBRID|E2EE") String privacyMode, @Size(min = 16, max = 64) byte[] e2eeSalt) {}

    record DeleteAccount(@NotBlank @Size(max = 128) String password) {}

    private final JdbcClient db;
    private final SyncService sync;
    private final AuthService auth;
    private final UserDataKeyService dataKeys;

    AccountController(JdbcClient db, SyncService sync, AuthService auth, UserDataKeyService dataKeys) {
        this.db = db;
        this.sync = sync;
        this.auth = auth;
        this.dataKeys = dataKeys;
    }

    @GetMapping
    Account get(@AuthenticationPrincipal Jwt jwt) {
        UUID userId = UUID.fromString(jwt.getSubject());
        Stored stored = db.sql("SELECT email, email_encrypted, privacy_mode, e2ee_salt FROM users WHERE id = :id")
                .param("id", userId)
                .query((rs, row) -> new Stored(rs.getString("email"), rs.getBytes("email_encrypted"),
                        rs.getString("privacy_mode"), rs.getBytes("e2ee_salt"))).single();
        // Decrypting takes a connection of its own, so the one above must be back in the pool first.
        String email = stored.encrypted() != null ? dataKeys.decryptEmail(userId, stored.encrypted()) : stored.email();
        return new Account(userId, email, stored.privacyMode(), stored.e2eeSalt());
    }

    @DeleteMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody DeleteAccount body) {
        auth.deleteAccount(UUID.fromString(jwt.getSubject()), body.password());
    }

    @PutMapping("/privacy")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void changePrivacy(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody PrivacyChange c) {
        sync.changePrivacyMode(UUID.fromString(jwt.getSubject()), c.privacyMode(), c.e2eeSalt());
    }
}
