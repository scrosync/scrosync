package com.scrosync.auth;

import com.scrosync.ApiException;
import com.scrosync.crypto.KeyRing;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Password reset by email link. Off unless SMTP, a sender and the app's public address are all set. */
@Service
public class PasswordResetService {

    static final Duration TTL = Duration.ofHours(1);
    /** Emails per account per hour, so nobody can flood someone's inbox through this form. */
    static final int PER_HOUR = 3;

    private static final Logger log = LoggerFactory.getLogger(PasswordResetService.class);

    private final JdbcClient db;
    private final PasswordEncoder passwords;
    private final KeyRing keyRing;
    private final ObjectProvider<JavaMailSender> mail;
    private final String smtpHost;
    private final String from;
    private final String appUrl;

    PasswordResetService(JdbcClient db, PasswordEncoder passwords, KeyRing keyRing, ObjectProvider<JavaMailSender> mail,
                         @Value("${spring.mail.host:}") String smtpHost,
                         @Value("${scrosync.mail-from:}") String from,
                         @Value("${scrosync.app-url:}") String appUrl) {
        this.db = db;
        this.passwords = passwords;
        this.keyRing = keyRing;
        this.mail = mail;
        this.smtpHost = smtpHost.trim();
        this.from = from.trim();
        this.appUrl = appUrl.trim().replaceAll("/+$", "");
    }

    boolean enabled() {
        return !smtpHost.isEmpty() && !from.isEmpty() && !appUrl.isEmpty();
    }

    /** Sends a reset link when the account exists. The caller answers the same either way. */
    public void request(String email) {
        if (!enabled()) throw new ApiException(HttpStatus.NOT_FOUND, "PASSWORD_RESET_UNAVAILABLE");
        var user = db.sql("SELECT id FROM users WHERE email_hash = :hash")
                .param("hash", keyRing.emailHash(email)).query(UUID.class).optional();
        if (user.isEmpty()) return;
        int recent = db.sql("SELECT count(*) FROM password_resets WHERE user_id = :user AND created_at > now() - interval '1 hour'")
                .param("user", user.get()).query(Integer.class).single();
        if (recent >= PER_HOUR) return;

        String token = Tokens.random();
        db.sql("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (:hash, :user, :expires)")
                .param("hash", Tokens.sha256(token)).param("user", user.get())
                .param("expires", OffsetDateTime.now().plus(TTL)).update();

        var message = new SimpleMailMessage();
        message.setFrom(from);
        message.setTo(email);
        message.setSubject("Reset your ScroSync password");
        message.setText("""
                Someone asked to reset the password of the ScroSync account for this address.

                Open this link within 1 hour to choose a new password:
                %s/reset-password?token=%s

                If you did not ask for this, ignore this email. Your password stays the same.
                """.formatted(appUrl, token));
        // Sent off the request thread: the answer must not wait on the mail server or reveal that the account exists.
        Thread.ofVirtual().name("password-reset-mail").start(() -> {
            try {
                mail.getObject().send(message);
            } catch (MailException e) {
                log.warn("Password reset email was not sent: {}", e.getClass().getSimpleName());
            }
        });
    }

    /** Expired links go within the hour, as the privacy policy says. */
    @Scheduled(fixedDelay = 3_600_000, initialDelay = 300_000)
    void purgeExpired() {
        db.sql("DELETE FROM password_resets WHERE expires_at < now()").update();
    }

    /** Sets a new password and signs every device out. Each link works once. */
    @Transactional
    public void reset(String token, String password) {
        String hash = Tokens.sha256(token);
        // Sign-in, refresh and reset all lock the user row first, so two of them queue instead of deadlocking.
        db.sql("SELECT id FROM users WHERE id = (SELECT user_id FROM password_resets WHERE token_hash = :hash) FOR NO KEY UPDATE")
                .param("hash", hash).query(UUID.class).optional();
        UUID user = db.sql("DELETE FROM password_resets WHERE token_hash = :hash AND expires_at > now() RETURNING user_id")
                .param("hash", hash).query(UUID.class).optional()
                .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "INVALID_RESET_TOKEN"));
        db.sql("UPDATE users SET password_hash = :hash, password_changed_at = clock_timestamp() WHERE id = :user")
                .param("hash", passwords.encode(password)).param("user", user).update();
        db.sql("DELETE FROM password_resets WHERE user_id = :user").param("user", user).update();
        db.sql("UPDATE refresh_tokens SET revoked = true WHERE user_id = :user").param("user", user).update();
    }
}
