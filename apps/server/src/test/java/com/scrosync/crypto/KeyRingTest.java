package com.scrosync.crypto;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.scrosync.ApiException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.Test;

class KeyRingTest {

    private static String key(int fill) {
        byte[] raw = new byte[32];
        java.util.Arrays.fill(raw, (byte) fill);
        return Base64.getEncoder().encodeToString(raw);
    }

    @Test
    void supportsKeyRotationAndAadBinding() {
        KeyRing ring = new KeyRing("1:" + key(1) + ",2:" + key(2), "", "2", "", "LOCAL", "", "", "", "", "", "transit", "transit", "", "", "", "", "", tools.jackson.databind.json.JsonMapper.builder().build());
        assertThat(ring.activeKeyId()).isEqualTo("2");
        byte[] aad = "user-1".getBytes(StandardCharsets.UTF_8);
        byte[] wrapped = ring.wrap("1", "secret".getBytes(StandardCharsets.UTF_8), aad);
        assertThat(new String(ring.unwrap("1", wrapped, aad), StandardCharsets.UTF_8)).isEqualTo("secret");
        assertThat(new String(ring.unwrap("2", ring.wrapActive("secret".getBytes(StandardCharsets.UTF_8), aad), aad), StandardCharsets.UTF_8))
                .isEqualTo("secret");
        assertThatThrownBy(() -> ring.unwrap("1", wrapped, "user-2".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> ring.unwrap("3", wrapped, aad)).isInstanceOf(ApiException.class);
        var user = java.util.UUID.randomUUID();
        assertThat(ring.plexClientId(user)).startsWith("scrosync-").hasSize(9 + 24).isEqualTo(ring.plexClientId(user))
                .isNotEqualTo(ring.plexClientId(java.util.UUID.randomUUID()));
    }

    @Test
    void severalKeysWithoutKeyOneNeedAPepper() {
        // The e-mail lookup hash falls back to key 1. Without it any key could be picked, and nobody could sign in after a restart.
        String two = "a:" + key(1) + ",b:" + key(2);
        assertThatThrownBy(() -> local(two, "")).isInstanceOf(IllegalStateException.class).hasMessageContaining("SCROSYNC_EMAIL_PEPPER");
        assertThat(local(two, "pepper").emailHash("a@b.c")).isEqualTo(local("1:" + key(3), "pepper").emailHash("a@b.c"));
        assertThat(local(two, "pepper").activeKeyId()).isEqualTo("a");
        assertThat(local("a:" + key(1), "").emailHash("a@b.c")).isEqualTo(local("1:" + key(1) + "," + two, "").emailHash("a@b.c"));
    }

    private static KeyRing local(String keys, String pepper) {
        return new KeyRing(keys, "", "", pepper, "LOCAL", "", "", "", "", "", "transit", "transit", "", "", "", "", "", tools.jackson.databind.json.JsonMapper.builder().build());
    }

    @Test
    void legacyMasterKeyIsKeyIdOneAndDecryptsLegacyFormat() {
        KeyRing ring = new KeyRing("", key(7), "", "", "LOCAL", "", "", "", "", "", "transit", "transit", "", "", "", "", "", tools.jackson.databind.json.JsonMapper.builder().build());
        assertThat(ring.activeKeyId()).isEqualTo("1");
        byte[] legacy = ring.wrap("1", "legacy-secret".getBytes(StandardCharsets.UTF_8), null);
        assertThat(ring.decryptLegacy(legacy)).isEqualTo("legacy-secret");
    }
}
