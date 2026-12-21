package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.crypto.UserDataKeyService;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** external_connections: Jellyfin, Emby, Plex and Stremio accounts. Credentials never leave the server once stored. */
@Service
public class ConnectionService {

    public record Connection(UUID id, String type, String baseUrl, String externalUserId, String syncDirection,
                             OffsetDateTime lastSyncedAt, String status, String syncCursor, OffsetDateTime createdAt) {

        public boolean imports() {
            return !syncDirection.equals("OUTBOUND");
        }

        public boolean exports() {
            return !syncDirection.equals("INBOUND");
        }
    }

    public record SyncReport(int imported, int exported, int skipped, String status) {}

    /** Last change ScroSync pushed to this media server, used to ignore the server's echo on the next pull. */
    public record Push(String action, OffsetDateTime pushedAt) {}

    public record ProgressState(String canonicalKey, double progressPct, OffsetDateTime lastWatchedAt) {}

    /** A connection with its owner, for the background two-way sync worker. */
    public record OwnedConnection(UUID userId, Connection connection) {}

    private static final String COLUMNS = "id, type, base_url, external_user_id, sync_direction, last_synced_at, status, sync_cursor, created_at";

    private final JdbcClient db;
    private final UserDataKeyService dataKeys;
    private final CredentialCipher legacyCipher;
    private final JsonMapper json;

    ConnectionService(JdbcClient db, UserDataKeyService dataKeys, CredentialCipher legacyCipher, JsonMapper json) {
        this.db = db;
        this.dataKeys = dataKeys;
        this.legacyCipher = legacyCipher;
        this.json = json;
    }

    /** credentials: a JSON object such as {"token": "..."} or {"authKey": "..."}. */
    public Connection create(UUID user, String type, String baseUrl, JsonNode credentials, String externalUserId, String direction) {
        if (baseUrl != null && !baseUrl.matches("https?://.+")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL");
        UUID id = UUID.randomUUID();
        db.sql("""
                INSERT INTO external_connections (id, user_id, type, base_url, encrypted_credentials, external_user_id, sync_direction, status)
                VALUES (:id, :user, :type, :url, :creds, :ext, :dir, 'NEW')
                """).param("id", id).param("user", user).param("type", type)
                .param("url", baseUrl == null ? null : baseUrl.replaceAll("/+$", ""))
                .param("creds", dataKeys.encrypt(user, json.writeValueAsString(credentials))).param("ext", externalUserId)
                .param("dir", direction == null ? "TWO_WAY" : direction).update();
        return get(user, id);
    }

    public List<Connection> list(UUID user) {
        return db.sql("SELECT " + COLUMNS + " FROM external_connections WHERE user_id = :user ORDER BY created_at")
                .param("user", user).query(Connection.class).list();
    }

    /** Connections whose last sync is null or older than the given interval; used by the periodic two-way worker. */
    public List<OwnedConnection> dueForSync(long staleSeconds) {
        return db.sql("SELECT user_id, " + COLUMNS + " FROM external_connections WHERE last_synced_at IS NULL OR last_synced_at < now() - make_interval(secs => :seconds)")
                .param("seconds", staleSeconds)
                .query((rs, row) -> new OwnedConnection(rs.getObject("user_id", UUID.class), new Connection(
                        rs.getObject("id", UUID.class), rs.getString("type"), rs.getString("base_url"),
                        rs.getString("external_user_id"), rs.getString("sync_direction"),
                        rs.getObject("last_synced_at", OffsetDateTime.class), rs.getString("status"),
                        rs.getString("sync_cursor"), rs.getObject("created_at", OffsetDateTime.class)))).list();
    }

    public Connection get(UUID user, UUID id) {
        return db.sql("SELECT " + COLUMNS + " FROM external_connections WHERE id = :id AND user_id = :user")
                .param("id", id).param("user", user).query(Connection.class).optional()
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "CONNECTION_NOT_FOUND"));
    }

    public boolean delete(UUID user, UUID id) {
        return db.sql("DELETE FROM external_connections WHERE id = :id AND user_id = :user").param("id", id).param("user", user).update() == 1;
    }

    public JsonNode credentials(UUID user, UUID id) {
        byte[] sealed = db.sql("SELECT encrypted_credentials FROM external_connections WHERE id = :id AND user_id = :user")
                .param("id", id).param("user", user).query(byte[].class).single();
        if (UserDataKeyService.isEnvelope(sealed)) return json.readTree(dataKeys.decrypt(user, sealed));
        // Legacy rows were encrypted with the single instance key: read once, then lazily re-encrypt with the user's DEK.
        String plaintext = legacyCipher.decrypt(sealed);
        db.sql("UPDATE external_connections SET encrypted_credentials = :creds WHERE id = :id AND user_id = :user")
                .param("creds", dataKeys.encrypt(user, plaintext)).param("id", id).param("user", user).update();
        return json.readTree(plaintext);
    }

    public void updateCursor(UUID id, String cursor) {
        db.sql("UPDATE external_connections SET sync_cursor = :cursor WHERE id = :id").param("cursor", cursor).param("id", id).update();
    }

    public void finish(UUID id, String status) {
        db.sql("UPDATE external_connections SET last_synced_at = now(), status = :status WHERE id = :id").param("status", status).param("id", id).update();
    }

    /** Completed movie/episode keys with their last play, for pushing "watched" outward. */
    public List<CompletedKey> completedKeys(UUID user) {
        return db.sql("""
                SELECT canonical_key, last_watched_at FROM canonical_media_state
                WHERE user_id = :user AND NOT deleted AND status = 'completed'
                """).param("user", user)
                .query((rs, row) -> new CompletedKey(rs.getString("canonical_key"),
                        rs.getObject("last_watched_at", OffsetDateTime.class))).list();
    }

    /** In-progress episode resume points for pushing progress to servers/trackers that support it. */
    public List<ProgressState> inProgressEpisodes(UUID user) {
        return db.sql("""
                SELECT canonical_key, max_progress_pct, last_watched_at FROM canonical_media_state
                WHERE user_id = :user AND NOT deleted AND status = 'in_progress'
                  AND max_progress_pct > 0 AND canonical_key LIKE 'show:%:s%:e%'
                """).param("user", user)
                .query((rs, row) -> new ProgressState(rs.getString("canonical_key"),
                        rs.getDouble("max_progress_pct"),
                        rs.getObject("last_watched_at", OffsetDateTime.class))).list();
    }

    /** Remember the last pushed action per item so a later pull recognizes the server's copy as an echo. */
    public void recordPush(UUID connectionId, String canonicalKey, String action) {
        db.sql("""
                INSERT INTO media_server_pushes (connection_id, canonical_key, action, pushed_at)
                VALUES (:connection, :key, :action, now())
                ON CONFLICT (connection_id, canonical_key) DO UPDATE
                    SET action = EXCLUDED.action, pushed_at = now()
                """).param("connection", connectionId).param("key", canonicalKey).param("action", action).update();
    }

    /** All recent pushes for one connection, keyed by canonical key. */
    public java.util.Map<String, Push> pushes(UUID connectionId) {
        var out = new java.util.HashMap<String, Push>();
        db.sql("SELECT canonical_key, action, pushed_at FROM media_server_pushes WHERE connection_id = :connection")
                .param("connection", connectionId)
                .query((rs, row) -> out.put(rs.getString("canonical_key"),
                        new Push(rs.getString("action"), rs.getObject("pushed_at", OffsetDateTime.class)))).list();
        return out;
    }

    public record CompletedKey(String canonicalKey, OffsetDateTime lastWatchedAt) {}
}
