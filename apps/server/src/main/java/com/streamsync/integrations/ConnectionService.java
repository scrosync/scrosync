package com.streamsync.integrations;

import com.streamsync.ApiException;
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
                             OffsetDateTime lastSyncedAt, String status, OffsetDateTime createdAt) {

        public boolean imports() {
            return !syncDirection.equals("OUTBOUND");
        }

        public boolean exports() {
            return !syncDirection.equals("INBOUND");
        }
    }

    public record SyncReport(int imported, int exported, int skipped, String status) {}

    private static final String COLUMNS = "id, type, base_url, external_user_id, sync_direction, last_synced_at, status, created_at";

    private final JdbcClient db;
    private final CredentialCipher cipher;
    private final JsonMapper json;

    ConnectionService(JdbcClient db, CredentialCipher cipher, JsonMapper json) {
        this.db = db;
        this.cipher = cipher;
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
                .param("creds", cipher.encrypt(json.writeValueAsString(credentials))).param("ext", externalUserId)
                .param("dir", direction == null ? "INBOUND" : direction).update();
        return get(user, id);
    }

    public List<Connection> list(UUID user) {
        return db.sql("SELECT " + COLUMNS + " FROM external_connections WHERE user_id = :user ORDER BY created_at")
                .param("user", user).query(Connection.class).list();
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
        return json.readTree(cipher.decrypt(sealed));
    }

    public void finish(UUID id, String status) {
        db.sql("UPDATE external_connections SET last_synced_at = now(), status = :status WHERE id = :id").param("status", status).param("id", id).update();
    }

    /** Completed movie/episode keys (TMDB-keyed) with their last play, for pushing "watched" outward. */
    public List<CompletedKey> completedKeys(UUID user) {
        return db.sql("""
                SELECT canonical_key, last_watched_at FROM canonical_media_state
                WHERE user_id = :user AND NOT deleted AND status = 'completed' AND canonical_key LIKE '%:tmdb:%'
                """).param("user", user).query(CompletedKey.class).list();
    }

    public record CompletedKey(String canonicalKey, OffsetDateTime lastWatchedAt) {}
}
