package com.scrosync.crypto;

import com.scrosync.ApiException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import tools.jackson.databind.json.JsonMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Server key ring for wrapping per-user DEKs. Supports rotation through a map of key ids:
 * {@code scrosync.master-keys=1:base64,2:base64} and {@code scrosync.active-key-id=2}.
 * The legacy single {@code scrosync.master-key} is treated as key id {@code 1}.
 */
@Component
public class KeyRing {

    private static final SecureRandom RANDOM = new SecureRandom();
    private final Map<String, SecretKeySpec> keys;
    private final String activeId;
    private final String legacyId = "1";
    private final byte[] emailPepper;
    private final AwsKmsClient aws;
    private final OpenBaoTransitClient openbao;

    KeyRing(@Value("${scrosync.master-keys:}") String spec,
            @Value("${scrosync.master-key:}") String legacyKey,
            @Value("${scrosync.active-key-id:}") String activeProp,
            @Value("${scrosync.email-pepper:}") String emailPepperRaw,
            @Value("${scrosync.kms.provider:OPENBAO}") String kmsProvider,
            @Value("${scrosync.kms.url:}") String kmsUrl,
            @Value("${scrosync.kms.token:}") String kmsToken,
            @Value("${scrosync.kms.token-file:}") String kmsTokenFile,
            @Value("${scrosync.kms.transit-key:}") String kmsTransitKey,
            @Value("${scrosync.kms.mount:}") String kmsMount,
            @Value("${scrosync.kms.namespace:}") String kmsNamespace,
            @Value("${scrosync.kms.key-id:}") String kmsKeyId,
            @Value("${scrosync.kms.region:}") String kmsRegion,
            @Value("${scrosync.kms.endpoint:}") String kmsEndpoint,
            @Value("${scrosync.kms.access-key:}") String kmsAccessKey,
            @Value("${scrosync.kms.secret-key:}") String kmsSecretKey,
            @Value("${scrosync.kms.session-token:}") String kmsSessionToken,
            JsonMapper json) {
        Map<String, SecretKeySpec> parsed = new LinkedHashMap<>();
        if (spec != null && !spec.isBlank()) {
            for (String entry : spec.split(",")) {
                String trimmed = entry.trim();
                if (trimmed.isEmpty()) continue;
                int sep = trimmed.indexOf(':');
                if (sep <= 0 || sep == trimmed.length() - 1) {
                    throw new IllegalStateException("scrosync.master-keys must be id:base64 pairs");
                }
                parsed.put(trimmed.substring(0, sep).trim(), decodeKey(trimmed.substring(sep + 1)));
            }
        }
        if (legacyKey != null && !legacyKey.isBlank() && !parsed.containsKey(legacyId)) {
            parsed.put(legacyId, decodeKey(legacyKey));
        }
        this.keys = Collections.unmodifiableMap(parsed);
        String provider = kmsProvider == null || kmsProvider.isBlank() ? "OPENBAO" : kmsProvider.trim().toUpperCase(java.util.Locale.ROOT);
        if (provider.equals("OPENBAO") || provider.equals("VAULT")) {
            String url = firstNonBlank(kmsUrl, System.getenv("OPENBAO_ADDR"), System.getenv("VAULT_ADDR"));
            String token = firstNonBlank(kmsToken, System.getenv("OPENBAO_TOKEN"), System.getenv("VAULT_TOKEN"));
            String keyName = kmsTransitKey == null || kmsTransitKey.isBlank() ? "scrosync-dek" : kmsTransitKey.trim();
            this.openbao = new OpenBaoTransitClient(url, token, kmsTokenFile, keyName, kmsMount, kmsNamespace, json);
            this.aws = null;
            this.activeId = "openbao:" + keyName;
        } else if (provider.equals("AWS") || provider.equals("AWS_KMS")) {
            String keyId = kmsKeyId == null ? "" : kmsKeyId.trim();
            if (keyId.isEmpty()) throw new IllegalStateException("scrosync.kms.key-id is required for AWS KMS");
            String region = firstNonBlank(kmsRegion, System.getenv("AWS_REGION"), System.getenv("AWS_DEFAULT_REGION"));
            String access = firstNonBlank(kmsAccessKey, System.getenv("AWS_ACCESS_KEY_ID"));
            String secret = firstNonBlank(kmsSecretKey, System.getenv("AWS_SECRET_ACCESS_KEY"));
            String token = firstNonBlank(kmsSessionToken, System.getenv("AWS_SESSION_TOKEN"));
            this.aws = new AwsKmsClient(keyId, region, kmsEndpoint, access, secret, token, json);
            this.openbao = null;
            this.activeId = "aws-kms:" + keyId;
        } else if (provider.equals("LOCAL")) {
            this.aws = null;
            this.openbao = null;
            String active = activeProp == null ? "" : activeProp.trim();
            if (active.isEmpty()) {
                if (keys.containsKey(legacyId)) active = legacyId;
                else if (!keys.isEmpty()) active = keys.keySet().iterator().next();
            }
            if (!keys.isEmpty() && !keys.containsKey(active)) {
                throw new IllegalStateException("scrosync.active-key-id does not name a configured master key");
            }
            this.activeId = active;
        } else {
            throw new IllegalStateException("scrosync.kms.provider must be OPENBAO, LOCAL or AWS");
        }
        if (emailPepperRaw != null && !emailPepperRaw.isBlank()) {
            try {
                this.emailPepper = java.security.MessageDigest.getInstance("SHA-256")
                        .digest(emailPepperRaw.getBytes(StandardCharsets.UTF_8));
            } catch (GeneralSecurityException e) {
                throw new IllegalStateException(e);
            }
        } else {
            SecretKeySpec base = keys.get(legacyId);
            if (base == null && keys.size() > 1) {
                throw new IllegalStateException("SCROSYNC_EMAIL_PEPPER is required when SCROSYNC_MASTER_KEYS has several keys and none has id 1");
            }
            if (base == null && !keys.isEmpty()) base = keys.values().iterator().next();
            if (base == null) throw new IllegalStateException("SCROSYNC_EMAIL_PEPPER is required when using external KMS");
            this.emailPepper = base.getEncoded();
        }
    }

    private static String firstNonBlank(String... values) {
        for (String v : values) if (v != null && !v.isBlank()) return v.trim();
        return "";
    }

    public String activeKeyId() {
        return activeId;
    }

    public boolean hasKey(String id) {
        return id.startsWith("aws-kms:") || id.startsWith("openbao:") || keys.containsKey(id);
    }

    /** AES-256-GCM wrap. Output is nonce(12) || ciphertext+tag. */
    public byte[] wrap(String keyId, byte[] plaintext, byte[] aad) {
        if (keyId.startsWith("openbao:")) {
            if (openbao == null) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
            return openbao.encrypt(plaintext, aad);
        }
        if (keyId.startsWith("aws-kms:")) {
            if (aws == null) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
            return aws.encrypt(plaintext, aad);
        }
        try {
            SecretKeySpec key = key(keyId);
            byte[] nonce = new byte[12];
            RANDOM.nextBytes(nonce);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            if (aad != null && aad.length > 0) cipher.updateAAD(aad);
            byte[] ct = cipher.doFinal(plaintext);
            return ByteBuffer.allocate(12 + ct.length).put(nonce).put(ct).array();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    public byte[] unwrap(String keyId, byte[] sealed, byte[] aad) {
        if (keyId.startsWith("openbao:")) {
            if (openbao == null) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
            return openbao.decrypt(sealed, aad);
        }
        if (keyId.startsWith("aws-kms:")) {
            if (aws == null) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
            return aws.decrypt(sealed, aad);
        }
        if (sealed == null || sealed.length <= 12) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        try {
            SecretKeySpec key = key(keyId);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, sealed, 0, 12));
            if (aad != null && aad.length > 0) cipher.updateAAD(aad);
            return cipher.doFinal(sealed, 12, sealed.length - 12);
        } catch (GeneralSecurityException e) {
            throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        }
    }

    public byte[] wrapActive(byte[] plaintext, byte[] aad) {
        return wrap(activeId, plaintext, aad);
    }

    /** Legacy CredentialCipher rows used AES-GCM under the single master key with no AAD. */
    public String decryptLegacy(byte[] sealed) {
        if (sealed == null || sealed.length <= 12) throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        try {
            SecretKeySpec key = key(legacyId);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, sealed, 0, 12));
            return new String(cipher.doFinal(sealed, 12, sealed.length - 12), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException e) {
            throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        }
    }

    /** Keyed lookup hash for normalized e-mail; stable across key rotation when key id 1 or email-pepper is kept. */
    public String emailHash(String normalizedEmail) {
        if (emailPepper.length == 0) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "MASTER_KEY_NOT_CONFIGURED");
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(emailPepper, "HmacSHA256"));
            return java.util.HexFormat.of().formatHex(mac.doFinal(normalizedEmail.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Stable per user, derived from the email pepper (not reversible to the key). */
    public String plexClientId(UUID user) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(emailPepper, "HmacSHA256"));
            return "scrosync-" + java.util.HexFormat.of().formatHex(mac.doFinal(("plex-client-id:" + user).getBytes(StandardCharsets.UTF_8))).substring(0, 24);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private SecretKeySpec key(String id) {
        SecretKeySpec key = keys.get(id);
        if (key == null) {
            if (keys.isEmpty()) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "MASTER_KEY_NOT_CONFIGURED");
            throw new ApiException(HttpStatus.CONFLICT, "CREDENTIALS_UNREADABLE");
        }
        return key;
    }

    private static SecretKeySpec decodeKey(String base64) {
        byte[] raw = Base64.getDecoder().decode(base64.trim());
        if (raw.length != 32) throw new IllegalStateException("Each master key must be 32 bytes, base64-encoded");
        return new SecretKeySpec(raw, "AES");
    }
}
