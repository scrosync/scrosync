package com.scrosync.integrations;

import com.scrosync.crypto.KeyRing;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Compatibility facade for the old single-key credential cipher: decrypts legacy rows and supplies the
 * stable Plex client id. New writes use per-user DEKs via {@code UserDataKeyService}.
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

    /** One Plex client per user, stable across restarts, so a Plex sign-in can only be finished by the user who started it. */
    public String plexClientId(UUID user) {
        return keyRing.plexClientId(user);
    }
}
