package com.scrosync.auth;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.scrosync.ApiException;
import com.scrosync.billing.BillingService;
import com.scrosync.crypto.KeyRing;
import com.scrosync.crypto.UserDataKeyService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class AuthService {

    static final Duration ACCESS_TTL = Duration.ofMinutes(15);
    static final Duration REFRESH_TTL = Duration.ofDays(30);
    static final Duration REUSE_GRACE = Duration.ofSeconds(30);

    /** refreshToken is null when it travels in the HttpOnly cookie instead (web). */
    public record Session(UUID userId, String accessToken, long expiresIn,
                          @JsonInclude(JsonInclude.Include.NON_NULL) String refreshToken) {}

    private record Credential(UUID id, String passwordHash) {}

    private record StoredRefresh(UUID id, UUID userId, UUID familyId, OffsetDateTime expiresAt, boolean revoked, boolean justRotated) {}

    private final JdbcClient db;
    private final PasswordEncoder passwords;
    private final JwtEncoder jwt;
    /** Checked against for unknown emails so login timing does not reveal which accounts exist. */
    private final String dummyHash;
    private final String registrationMode;
    private final Set<String> inviteCodes;
    private final KeyRing keyRing;
    private final UserDataKeyService dataKeys;
    private final BillingService billing;
    private final TransactionTemplate tx;

    AuthService(JdbcClient db, PasswordEncoder passwords, JwtEncoder jwt, KeyRing keyRing, UserDataKeyService dataKeys,
                BillingService billing, TransactionTemplate tx,
                @Value("${scrosync.registration-mode:OPEN}") String registrationMode,
                @Value("${scrosync.invite-codes:}") String inviteCodes) {
        this.db = db;
        this.passwords = passwords;
        this.jwt = jwt;
        this.keyRing = keyRing;
        this.dataKeys = dataKeys;
        this.billing = billing;
        this.tx = tx;
        this.dummyHash = passwords.encode(Tokens.random());
        this.registrationMode = registrationMode == null ? "OPEN" : registrationMode.trim().toUpperCase(Locale.ROOT);
        if (!this.registrationMode.equals("OPEN") && !this.registrationMode.equals("INVITE") && !this.registrationMode.equals("CLOSED")) {
            throw new IllegalStateException("scrosync.registration-mode must be OPEN, INVITE or CLOSED");
        }
        this.inviteCodes = Arrays.stream(inviteCodes == null ? new String[0] : inviteCodes.split(","))
                .map(String::trim).filter(s -> !s.isEmpty()).collect(Collectors.toUnmodifiableSet());
    }

    public Session register(String email, String password, String inviteCode) {
        if (registrationMode.equals("CLOSED")) throw new ApiException(HttpStatus.FORBIDDEN, "REGISTRATION_CLOSED");
        if (registrationMode.equals("INVITE") && !validInvite(inviteCode)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "INVALID_INVITE");
        }
        UUID id = UUID.randomUUID();
        String emailHash = keyRing.emailHash(email);
        String passwordHash = passwords.encode(password);
        // Made before the transaction opens: no database connection waits for the key store.
        var key = dataKeys.newKey(id);
        return tx.execute(status -> {
            int inserted = db.sql("""
                            INSERT INTO users (id, email_hash, email_encrypted, password_hash)
                            VALUES (:id, :hash, :encrypted, :passwordHash)
                            ON CONFLICT (email_hash) DO NOTHING
                            """)
                    .param("id", id).param("hash", emailHash).param("encrypted", dataKeys.encryptEmail(key, email))
                    .param("passwordHash", passwordHash).update();
            if (inserted == 0) throw new ApiException(HttpStatus.CONFLICT, "EMAIL_TAKEN");
            db.sql("INSERT INTO user_sync_state (user_id) VALUES (:id)").param("id", id).update();
            dataKeys.store(key);
            return issue(id, 0, UUID.randomUUID(), UUID.randomUUID());
        });
    }

    /**
     * Permanently removes the account and all cascaded data (library, credentials, secrets, tokens). Paid web plans are
     * cancelled first, without a transaction: that waits for the payment provider, and an error there keeps the account.
     */
    public void deleteAccount(UUID userId, String password) {
        var credential = db.sql("SELECT id, password_hash FROM users WHERE id = :id")
                .param("id", userId).query((rs, row) -> new Credential(rs.getObject("id", UUID.class), rs.getString("password_hash"))).optional();
        boolean ok = credential.isPresent() && passwords.matches(password, credential.get().passwordHash());
        if (!ok) throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS");
        billing.endPlans(userId);
        db.sql("DELETE FROM users WHERE id = :id").param("id", userId).update();
    }

    private boolean validInvite(String inviteCode) {
        if (inviteCode == null || inviteCode.isBlank() || inviteCodes.isEmpty()) return false;
        byte[] given = inviteCode.trim().getBytes(StandardCharsets.UTF_8);
        boolean any = false;
        for (String code : inviteCodes) {
            any |= MessageDigest.isEqual(given, code.getBytes(StandardCharsets.UTF_8));
        }
        return any;
    }

    public Session login(String email, String password) {
        var credential = db.sql("SELECT id, password_hash FROM users WHERE email_hash = :emailHash")
                .param("emailHash", keyRing.emailHash(email))
                .query((rs, row) -> new Credential(rs.getObject("id", UUID.class), rs.getString("password_hash"))).optional();
        boolean ok = passwords.matches(password, credential.map(Credential::passwordHash).orElse(dummyHash));
        if (credential.isEmpty() || !ok) throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS");
        UUID user = credential.get().id();
        return tx.execute(status -> {
            // A password reset may have finished since the check above. The lock makes a later one wait, and then end this session.
            long changed = db.sql("SELECT " + PasswordChanges.MICROS + " FROM users WHERE id = :id AND password_hash = :hash FOR SHARE")
                    .param("id", user).param("hash", credential.get().passwordHash()).query(Long.class).optional()
                    .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS"));
            return issue(user, changed, UUID.randomUUID(), UUID.randomUUID());
        });
    }

    /**
     * Rotates a refresh token. Presenting an already-rotated token means it leaked (or two clients share it):
     * the whole family is revoked, so the attacker's and the victim's copies both die.
     * Exception: within REUSE_GRACE of the rotation, while its successor is unused, the old token gets another
     * successor. A reloaded browser tab cancels the in-flight refresh after the server rotated but before the new
     * cookie landed, and would otherwise sign the user out.
     * noRollbackFor keeps that revocation committed while the 401 propagates.
     */
    @Transactional(noRollbackFor = ApiException.class)
    public Session refresh(String rawToken) {
        // The user row first, then the token, in the order a password reset takes them: the new token is either
        // revoked by the reset or never issued.
        long changed = db.sql("SELECT " + PasswordChanges.MICROS
                        + " FROM users WHERE id = (SELECT user_id FROM refresh_tokens WHERE token_hash = :hash) FOR NO KEY UPDATE")
                .param("hash", Tokens.sha256(rawToken)).query(Long.class).optional()
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_REFRESH_TOKEN"));
        // FOR UPDATE serializes concurrent use of one token: the loser sees revoked=true and trips reuse detection.
        var token = db.sql("""
                        SELECT t.id, t.user_id, t.family_id, t.expires_at, t.revoked,
                               coalesce(n.created_at > now() - make_interval(secs => :grace) AND NOT n.revoked, false) AS just_rotated
                        FROM refresh_tokens t LEFT JOIN refresh_tokens n ON n.id = t.replaced_by_id
                        WHERE t.token_hash = :hash FOR UPDATE OF t""")
                .param("hash", Tokens.sha256(rawToken)).param("grace", REUSE_GRACE.toSeconds())
                .query((rs, row) -> new StoredRefresh(
                        rs.getObject("id", UUID.class), rs.getObject("user_id", UUID.class), rs.getObject("family_id", UUID.class),
                        rs.getObject("expires_at", OffsetDateTime.class), rs.getBoolean("revoked"), rs.getBoolean("just_rotated"))).optional()
                .orElseThrow(() -> new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_REFRESH_TOKEN"));
        if (token.justRotated() && token.expiresAt().isAfter(OffsetDateTime.now())) return issue(token.userId(), changed, token.familyId(), UUID.randomUUID());
        if (token.revoked()) {
            db.sql("UPDATE refresh_tokens SET revoked = true WHERE family_id = :family").param("family", token.familyId()).update();
            throw new ApiException(HttpStatus.UNAUTHORIZED, "TOKEN_REUSE_DETECTED");
        }
        if (token.expiresAt().isBefore(OffsetDateTime.now())) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "REFRESH_TOKEN_EXPIRED");
        }
        UUID nextId = UUID.randomUUID();
        db.sql("UPDATE refresh_tokens SET revoked = true, replaced_by_id = :next WHERE id = :id")
                .param("next", nextId).param("id", token.id()).update();
        return issue(token.userId(), changed, token.familyId(), nextId);
    }

    /** Revokes the token's whole family (this device's login). Unknown tokens are ignored. */
    public void logout(String rawToken) {
        db.sql("UPDATE refresh_tokens SET revoked = true WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = :hash)")
                .param("hash", Tokens.sha256(rawToken)).update();
    }

    /** Skips rows another request holds, so it never waits and cannot deadlock with a reset or sign-out. */
    @Scheduled(fixedDelay = 3_600_000, initialDelay = 300_000)
    public int purgeExpired() {
        return db.sql("DELETE FROM refresh_tokens WHERE id IN (SELECT id FROM refresh_tokens WHERE expires_at < now() FOR UPDATE SKIP LOCKED)").update();
    }

    private Session issue(UUID userId, long passwordChanged, UUID familyId, UUID tokenId) {
        String refresh = Tokens.random();
        db.sql("INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at) VALUES (:id, :user, :hash, :family, :expires)")
                .param("id", tokenId).param("user", userId).param("hash", Tokens.sha256(refresh))
                .param("family", familyId).param("expires", OffsetDateTime.now().plus(REFRESH_TTL))
                .update();
        Instant now = Instant.now();
        var claims = JwtClaimsSet.builder()
                .issuer("scrosync").subject(userId.toString())
                .issuedAt(now).expiresAt(now.plus(ACCESS_TTL))
                .claim(PasswordChanges.CLAIM, passwordChanged)
                .build();
        String access = jwt.encode(JwtEncoderParameters.from(claims)).getTokenValue();
        return new Session(userId, access, ACCESS_TTL.toSeconds(), refresh);
    }
}
