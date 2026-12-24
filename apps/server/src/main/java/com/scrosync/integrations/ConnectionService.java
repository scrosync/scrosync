package com.scrosync.integrations;

import com.scrosync.ApiException;
import com.scrosync.crypto.UserDataKeyService;
import java.net.URI;
import java.sql.Types;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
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

    /**
     * Last change ScroSync pushed to this media server, used to ignore the server's echo on the next pull. For trackers:
     * the newest play they already have. watchedAt is the time of the play or resume point itself.
     */
    public record Push(String action, OffsetDateTime pushedAt, OffsetDateTime watchedAt) {}

    public record ProgressState(String canonicalKey, double progressPct, OffsetDateTime lastWatchedAt) {}

    /** A connection that is due, with its owner, for the background two-way sync worker. */
    public record Due(UUID userId, UUID id) {}

    private static final String COLUMNS = "id, type, base_url, external_user_id, sync_direction, last_synced_at, status, sync_cursor, created_at";

    private final JdbcClient db;
    private final UserDataKeyService dataKeys;
    private final CredentialCipher legacyCipher;
    private final AddressGuard guard;
    private final JsonMapper json;

    ConnectionService(JdbcClient db, UserDataKeyService dataKeys, CredentialCipher legacyCipher, AddressGuard guard, JsonMapper json) {
        this.db = db;
        this.dataKeys = dataKeys;
        this.legacyCipher = legacyCipher;
        this.guard = guard;
        this.json = json;
    }

    /**
     * credentials: a JSON object such as {"token": "..."} or {"authKey": "..."}. Connecting a tracker or the same media
     * server again replaces its sign-in and keeps the record of what was already sent.
     */
    public Connection create(UUID user, String type, String baseUrl, JsonNode credentials, String externalUserId, String direction) {
        if (baseUrl != null) {
            if (!baseUrl.matches("https?://.+")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL");
            guard.check(uri(baseUrl));
        }
        String url = baseUrl == null ? null : baseUrl.replaceAll("/+$", "");
        byte[] sealed = dataKeys.encrypt(user, json.writeValueAsString(credentials));
        String dir = direction == null ? "TWO_WAY" : direction;
        var known = db.sql("""
                UPDATE external_connections SET encrypted_credentials = :creds, sync_direction = :dir, status = 'NEW', last_attempt_at = NULL
                WHERE user_id = :user AND type = :type AND base_url = :url AND external_user_id IS NOT DISTINCT FROM :ext RETURNING id
                """).param("creds", sealed).param("dir", dir).param("user", user).param("type", type).param("url", url, Types.VARCHAR)
                .param("ext", externalUserId, Types.VARCHAR).query(UUID.class).list();
        if (!known.isEmpty()) return get(user, known.getFirst());
        // FOR SHARE: a switch to Strict E2EE that runs right now must not leave a connection behind.
        UUID id = db.sql("""
                INSERT INTO external_connections (id, user_id, type, base_url, encrypted_credentials, external_user_id, sync_direction, status)
                SELECT :id, id, :type, :url, :creds, :ext, :dir, 'NEW' FROM users WHERE id = :user AND privacy_mode <> 'E2EE' FOR SHARE
                ON CONFLICT (user_id, type) WHERE type IN ('TRAKT', 'SIMKL', 'ANILIST')
                    DO UPDATE SET encrypted_credentials = EXCLUDED.encrypted_credentials, status = 'NEW', last_attempt_at = NULL
                RETURNING id
                """).param("id", UUID.randomUUID()).param("user", user).param("type", type)
                .param("url", url).param("creds", sealed).param("ext", externalUserId)
                .param("dir", dir).query(UUID.class).optional()
                .orElseThrow(() -> new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED"));
        return get(user, id);
    }

    private static URI uri(String baseUrl) {
        try {
            return URI.create(baseUrl);
        } catch (IllegalArgumentException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL");
        }
    }

    public List<Connection> list(UUID user) {
        return db.sql("SELECT " + COLUMNS + " FROM external_connections WHERE user_id = :user ORDER BY created_at")
                .param("user", user).query(Connection.class).list();
    }

    /**
     * Connections that nobody runs and whose last run is older than the given interval, longest wait first. One that
     * needs a new sign-in is tried once a day, in case the other service only refused it for a while.
     */
    public List<Due> dueForSync(long staleSeconds) {
        return db.sql("""
                SELECT user_id, id FROM external_connections
                WHERE (claimed_until IS NULL OR claimed_until < now())
                  AND (last_attempt_at IS NULL OR last_attempt_at <= now() - GREATEST(make_interval(secs => :seconds),
                    CASE WHEN status = 'NEEDS_REAUTH' THEN interval '1 day' END))
                ORDER BY last_attempt_at NULLS FIRST
                """).param("seconds", staleSeconds)
                .query((rs, row) -> new Due(rs.getObject("user_id", UUID.class), rs.getObject("id", UUID.class))).list();
    }

    /** Takes the connection for one run. Empty when another run has it, or ran less than minAgeSeconds ago. */
    public Optional<Connection> claim(UUID user, UUID id, long minAgeSeconds) {
        return db.sql("""
                UPDATE external_connections SET claimed_until = now() + interval '30 minutes', last_attempt_at = now()
                WHERE id = :id AND user_id = :user AND (claimed_until IS NULL OR claimed_until < now())
                  AND (last_attempt_at IS NULL OR last_attempt_at <= now() - make_interval(secs => :age))
                RETURNING\s""" + COLUMNS).param("id", id).param("user", user).param("age", minAgeSeconds)
                .query(Connection.class).optional();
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
        var credentials = json.readTree(legacyCipher.decrypt(sealed));
        saveCredentials(user, id, credentials);
        return credentials;
    }

    public void saveCredentials(UUID user, UUID id, JsonNode credentials) {
        db.sql("UPDATE external_connections SET encrypted_credentials = :creds WHERE id = :id AND user_id = :user")
                .param("creds", dataKeys.encrypt(user, json.writeValueAsString(credentials))).param("id", id).param("user", user).update();
    }

    public void updateCursor(UUID id, String cursor) {
        db.sql("UPDATE external_connections SET sync_cursor = :cursor WHERE id = :id").param("cursor", cursor).param("id", id).update();
    }

    /** Ends a claimed run. Only a run that worked moves last_synced_at. */
    public void finish(UUID id, String status) {
        db.sql("""
                UPDATE external_connections SET status = :status, claimed_until = NULL, last_attempt_at = now(),
                    last_synced_at = CASE WHEN :status = 'OK' THEN now() ELSE last_synced_at END
                WHERE id = :id
                """).param("status", status).param("id", id).update();
    }

    /** Completed movie/episode keys with their last play, for pushing "watched" outward. Resuming a watched title is not a play. */
    public List<CompletedKey> completedKeys(UUID user) {
        return db.sql("""
                SELECT canonical_key, COALESCE(p.watched_at, s.last_watched_at) AS last_watched_at,
                       COALESCE(p.timestamp_precision, 'exact') AS precision
                FROM canonical_media_state s
                LEFT JOIN (SELECT DISTINCT ON (canonical_key) canonical_key, watched_at, timestamp_precision FROM watch_events
                           WHERE user_id = :user AND status = 'completed' AND NOT deleted
                           ORDER BY canonical_key, watched_at DESC) p USING (canonical_key)
                WHERE s.user_id = :user AND NOT s.deleted AND s.status = 'completed'
                """).param("user", user)
                .query((rs, row) -> new CompletedKey(rs.getString("canonical_key"),
                        rs.getObject("last_watched_at", OffsetDateTime.class), rs.getString("precision"))).list();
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
    public void recordPush(UUID connectionId, String canonicalKey, String action, OffsetDateTime watchedAt) {
        db.sql("""
                INSERT INTO media_server_pushes (connection_id, canonical_key, action, pushed_at, watched_at)
                VALUES (:connection, :key, :action, now(), :watchedAt)
                ON CONFLICT (connection_id, canonical_key) DO UPDATE
                    SET action = EXCLUDED.action, pushed_at = now(), watched_at = EXCLUDED.watched_at
                """).param("connection", connectionId).param("key", canonicalKey).param("action", action)
                .param("watchedAt", watchedAt, Types.TIMESTAMP_WITH_TIMEZONE).update();
    }

    /** Remember plays a tracker has, whether ScroSync sent them or read them there. The newest play per title stays. */
    public void recordWatched(UUID connectionId, Map<String, OffsetDateTime> plays) {
        if (plays.isEmpty()) return;
        db.sql("""
                INSERT INTO media_server_pushes AS p (connection_id, canonical_key, action, pushed_at, watched_at)
                SELECT c.id, e.key, 'WATCHED', now(), CAST(e.value AS timestamptz) FROM external_connections c, jsonb_each_text(CAST(:plays AS jsonb)) e
                WHERE c.id = :connection FOR KEY SHARE OF c
                ON CONFLICT (connection_id, canonical_key) DO UPDATE SET action = 'WATCHED', pushed_at = now(),
                    watched_at = CASE WHEN p.action = 'WATCHED' THEN GREATEST(p.watched_at, EXCLUDED.watched_at) ELSE EXCLUDED.watched_at END
                """).param("connection", connectionId).param("plays", json.writeValueAsString(plays)).update();
    }

    /** All recent pushes for one connection, keyed by canonical key. */
    public Map<String, Push> pushes(UUID connectionId) {
        var out = new HashMap<String, Push>();
        db.sql("SELECT canonical_key, action, pushed_at, watched_at FROM media_server_pushes WHERE connection_id = :connection")
                .param("connection", connectionId)
                .query((rs, row) -> out.put(rs.getString("canonical_key"),
                        new Push(rs.getString("action"), rs.getObject("pushed_at", OffsetDateTime.class),
                                rs.getObject("watched_at", OffsetDateTime.class)))).list();
        return out;
    }

    /** precision of lastWatchedAt: exact, day_only or unknown. */
    public record CompletedKey(String canonicalKey, OffsetDateTime lastWatchedAt, String precision) {}
}
