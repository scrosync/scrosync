package com.scrosync.crypto;

import com.scrosync.ApiException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Per-user data-encryption key (DEK): a random 32-byte key wrapped by {@link KeyRing}.
 * Used to encrypt connector credentials so the instance master key only wraps DEKs.
 * When the active key-ring key changes, the DEK is lazily re-wrapped on the next read.
 * The key ring can be a remote key store that answers slowly: call this outside transactions, and never from a row
 * mapper, so that no database connection is held while it waits.
 */
@Service
public class UserDataKeyService {

    private static final byte[] MAGIC = {'S', 'S', 'D', 'K', '1'};
    private static final SecureRandom RANDOM = new SecureRandom();

    private record Stored(byte[] wrappedDek, String kekId) {}

    /** A new user's key, not stored yet. */
    public record NewKey(UUID userId, SecretKeySpec dek, byte[] wrappedDek, String kekId) {}

    private final JdbcClient db;
    private final KeyRing keyRing;

    UserDataKeyService(JdbcClient db, KeyRing keyRing) {
        this.db = db;
        this.keyRing = keyRing;
    }

    public static boolean isEnvelope(byte[] sealed) {
        if (sealed == null || sealed.length < MAGIC.length + 12 + 16) return false;
        for (int i = 0; i < MAGIC.length; i++) if (sealed[i] != MAGIC[i]) return false;
        return true;
    }

    public byte[] encrypt(UUID userId, String plaintext) {
        return encrypt(keyFor(userId), userId, "credential", plaintext);
    }

    public String decrypt(UUID userId, byte[] sealed) {
        return decrypt(userId, "credential", sealed);
    }

    public byte[] encryptEmail(UUID userId, String email) {
        return encrypt(keyFor(userId), userId, "email", email);
    }

    public byte[] encryptEmail(NewKey key, String email) {
        return encrypt(key.dek(), key.userId(), "email", email);
    }

    /** Uses the key store but not the database, so registration can call it before its transaction. */
    public NewKey newKey(UUID userId) {
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        return new NewKey(userId, new SecretKeySpec(raw, "AES"), keyRing.wrapActive(raw, dekAad(userId)), keyRing.activeKeyId());
    }

    /** False when the user already has a key. */
    public boolean store(NewKey key) {
        return db.sql("""
                INSERT INTO user_data_keys (user_id, wrapped_dek, kek_id) VALUES (:user, :wrapped, :kek)
                ON CONFLICT (user_id) DO NOTHING
                """).param("user", key.userId()).param("wrapped", key.wrappedDek()).param("kek", key.kekId()).update() == 1;
    }

    public String decryptEmail(UUID userId, byte[] sealed) {
        return decrypt(userId, "email", sealed);
    }

    private static byte[] encrypt(SecretKeySpec dek, UUID userId, String purpose, String plaintext) {
        try {
            byte[] nonce = new byte[12];
            RANDOM.nextBytes(nonce);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, dek, new GCMParameterSpec(128, nonce));
            cipher.updateAAD(aad(userId, purpose));
            byte[] ct = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.allocate(MAGIC.length + 12 + ct.length).put(MAGIC).put(nonce).put(ct).array();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private String decrypt(UUID userId, String purpose, byte[] sealed) {
        if (!isEnvelope(sealed)) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        SecretKeySpec dek = keyFor(userId);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, dek, new GCMParameterSpec(128, sealed, MAGIC.length, 12));
            cipher.updateAAD(aad(userId, purpose));
            int offset = MAGIC.length + 12;
            return new String(cipher.doFinal(sealed, offset, sealed.length - offset), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException e) {
            throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        }
    }

    private SecretKeySpec keyFor(UUID userId) {
        Stored stored = db.sql("SELECT wrapped_dek, kek_id FROM user_data_keys WHERE user_id = :user")
                .param("user", userId)
                .query((rs, row) -> new Stored(rs.getBytes("wrapped_dek"), rs.getString("kek_id")))
                .optional().orElse(null);
        byte[] aad = dekAad(userId);
        if (stored != null) {
            byte[] raw = keyRing.unwrap(stored.kekId(), stored.wrappedDek(), aad);
            if (raw.length != 32) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
            if (!stored.kekId().equals(keyRing.activeKeyId()) && keyRing.hasKey(keyRing.activeKeyId())) {
                byte[] rewrap = keyRing.wrapActive(raw, aad);
                db.sql("UPDATE user_data_keys SET wrapped_dek = :wrapped, kek_id = :kek, rotated_at = now() WHERE user_id = :user AND kek_id = :old")
                        .param("wrapped", rewrap).param("kek", keyRing.activeKeyId()).param("user", userId).param("old", stored.kekId()).update();
            }
            return new SecretKeySpec(raw, "AES");
        }
        NewKey created = newKey(userId);
        return store(created) ? created.dek() : keyFor(userId); // false: another request won the race
    }

    private static byte[] dekAad(UUID userId) {
        return ("scrosync/user-dek/v1/" + userId).getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] aad(UUID userId, String purpose) {
        return ("scrosync/" + purpose + "/v1/" + userId).getBytes(StandardCharsets.UTF_8);
    }
}
