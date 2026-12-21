package com.scrosync.auth;

import com.scrosync.crypto.KeyRing;
import com.scrosync.crypto.UserDataKeyService;
import java.util.UUID;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/** One-time upgrade path for accounts created before e-mail encryption: hash + encrypt, clear plaintext. */
@Component
class EmailBackfill implements ApplicationRunner {

    private final JdbcClient db;
    private final KeyRing keyRing;
    private final UserDataKeyService dataKeys;

    EmailBackfill(JdbcClient db, KeyRing keyRing, UserDataKeyService dataKeys) {
        this.db = db;
        this.keyRing = keyRing;
        this.dataKeys = dataKeys;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        var rows = db.sql("SELECT id, email FROM users WHERE email IS NOT NULL")
                .query((rs, row) -> new Object[] {rs.getObject("id", UUID.class), rs.getString("email")}).list();
        for (Object[] row : rows) {
            UUID id = (UUID) row[0];
            String email = (String) row[1];
            db.sql("""
                    UPDATE users SET email_hash = :hash, email_encrypted = :encrypted, email = NULL
                    WHERE id = :id
                    """)
                    .param("hash", keyRing.emailHash(email))
                    .param("encrypted", dataKeys.encryptEmail(id, email))
                    .param("id", id).update();
        }
    }
}
