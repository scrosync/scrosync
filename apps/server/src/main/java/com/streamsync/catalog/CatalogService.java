package com.streamsync.catalog;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/** Shared provider_item_id -> tmdb/imdb/tvdb cache. Same answer for every user, so no sync_rev. */
@Service
public class CatalogService {

    public record Key(@NotBlank @Size(max = 32) String provider, @NotBlank @Size(max = 256) String providerItemId) {}

    public record Mapping(@NotBlank @Size(max = 32) String provider,
                          @NotBlank @Size(max = 256) String providerItemId,
                          Integer tmdbId,
                          @Pattern(regexp = "tt\\d{1,12}") String imdbId,
                          Integer tvdbId,
                          @Pattern(regexp = "movie|series|episode") String mediaType) {}

    private final JdbcClient db;

    CatalogService(JdbcClient db) {
        this.db = db;
    }

    public List<Mapping> resolve(List<Key> keys) {
        if (keys.isEmpty()) return List.of();
        // Spring expands a list of Object[] into (?, ?), (?, ?), ...
        List<Object[]> pairs = keys.stream().map(k -> new Object[] {k.provider(), k.providerItemId()}).toList();
        return db.sql("SELECT * FROM catalog_mappings WHERE (provider, provider_item_id) IN (:pairs)")
                .param("pairs", pairs).query(Mapping.class).list();
    }

    /** Fills gaps only: one account cannot overwrite ids that other users already rely on. */
    public void upsert(Mapping m) {
        db.sql("""
                INSERT INTO catalog_mappings AS m (provider, provider_item_id, tmdb_id, imdb_id, tvdb_id, media_type)
                VALUES (:provider, :providerItemId, :tmdbId, :imdbId, :tvdbId, :mediaType)
                ON CONFLICT (provider, provider_item_id) DO UPDATE SET
                    tmdb_id = COALESCE(m.tmdb_id, EXCLUDED.tmdb_id),
                    imdb_id = COALESCE(m.imdb_id, EXCLUDED.imdb_id),
                    tvdb_id = COALESCE(m.tvdb_id, EXCLUDED.tvdb_id),
                    media_type = COALESCE(m.media_type, EXCLUDED.media_type),
                    updated_at = now()
                """).paramSource(m).update();
    }
}
