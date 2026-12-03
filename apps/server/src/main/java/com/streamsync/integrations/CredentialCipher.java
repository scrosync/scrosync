package com.streamsync.integrations;

import com.streamsync.ApiException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * AES-256-GCM for media-server tokens and the Stremio authKey at rest (external_connections.encrypted_credentials).
 * Key: STREAMSYNC_MASTER_KEY, base64 of 32 random bytes (openssl rand -base64 32). Stored as nonce(12) || ciphertext+tag.
 */
@Component
public class CredentialCipher {

    private static final SecureRandom RANDOM = new SecureRandom();
    private final SecretKeySpec key;

    CredentialCipher(@Value("${streamsync.master-key:}") String masterKey) {
        byte[] raw = masterKey.isBlank() ? null : Base64.getDecoder().decode(masterKey.trim());
        if (raw != null && raw.length != 32) throw new IllegalStateException("streamsync.master-key must be 32 bytes, base64-encoded");
        this.key = raw == null ? null : new SecretKeySpec(raw, "AES");
    }

    public byte[] encrypt(String plaintext) {
        try {
            byte[] nonce = new byte[12];
            RANDOM.nextBytes(nonce);
            var cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(), new GCMParameterSpec(128, nonce));
            byte[] ct = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.allocate(12 + ct.length).put(nonce).put(ct).array();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    public String decrypt(byte[] sealed) {
        try {
            var cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, sealed, 0, 12));
            return new String(cipher.doFinal(sealed, 12, sealed.length - 12), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException e) {
            throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        }
    }

    /** Stable per installation (derived from the master key, which it does not reveal), so Plex sees one client across restarts. */
    public String installationId() {
        try {
            var mac = javax.crypto.Mac.getInstance("HmacSHA256");
            mac.init(key());
            return "streamsync-" + java.util.HexFormat.of().formatHex(mac.doFinal("plex-client-id".getBytes(StandardCharsets.UTF_8))).substring(0, 24);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private SecretKeySpec key() {
        if (key == null) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "MASTER_KEY_NOT_CONFIGURED");
        return key;
    }
}
