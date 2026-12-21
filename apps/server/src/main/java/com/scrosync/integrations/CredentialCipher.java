package com.scrosync.integrations;

import com.scrosync.crypto.KeyRing;
import org.springframework.stereotype.Component;

/**
 * Compatibility facade for the old single-key credential cipher: decrypts legacy rows and supplies the
 * stable Plex installation id. New writes use per-user DEKs via {@code UserDataKeyService}.
 */
@Component
public class CredentialCipher {

    private final KeyRing keyRing;

    CredentialCipher(KeyRing keyRing) {
        this.keyRing = keyRing;
    }

    /** Decrypts rows written before per-user DEKs (AES-256-GCM under scrosync.master-key, no AAD). */
    public String decrypt(byte[] sealed) {
        return keyRing.decryptLegacy(sealed);
    }

    /** Stable per installation (derived from the active key, which it does not reveal), so Plex sees one client across restarts. */
    public String installationId() {
        return keyRing.installationId();
    }
}
