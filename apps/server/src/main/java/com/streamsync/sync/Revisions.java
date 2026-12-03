package com.streamsync.sync;

import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * The per-user revision lock behind gap-free delta sync. Every user write (push, scrobble, webhook, import)
 * calls {@link #next} first inside its transaction, stamps rows with that revision, then {@link #commit}s it.
 */
@Component
public class Revisions {

    private final JdbcClient db;

    Revisions(JdbcClient db) {
        this.db = db;
    }

    /** Locks the user's revision row until the surrounding transaction ends; returns the revision to stamp. */
    public long next(UUID userId) {
        return db.sql("SELECT current_rev FROM user_sync_state WHERE user_id = :user FOR UPDATE")
                .param("user", userId).query(Long.class).single() + 1;
    }

    public void commit(UUID userId, long rev) {
        db.sql("UPDATE user_sync_state SET current_rev = :rev WHERE user_id = :user").param("rev", rev).param("user", userId).update();
    }

    public String privacyMode(UUID userId) {
        return db.sql("SELECT privacy_mode FROM users WHERE id = :user").param("user", userId).query(String.class).single();
    }
}
