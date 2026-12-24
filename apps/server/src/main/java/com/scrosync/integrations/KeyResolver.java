package com.scrosync.integrations;

import com.scrosync.catalog.MetadataService;
import com.scrosync.sync.CanonicalKeys;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Turns what a player reports into a canonical key, preferring TMDB ids so every source lands on the same key.
 * Media servers report EPISODE-level ids, which TMDB /find maps to the show and its own S/E numbering.
 */
@Component
public class KeyResolver {

    /** type: movie or episode. episodeLevelIds: the ids identify the episode itself, not its show. */
    public record Ids(String type, Integer tmdbId, String imdbId, Integer tvdbId, Integer season, Integer episode,
                      boolean episodeLevelIds, String title) {}

    private final MetadataService metadata;

    KeyResolver(MetadataService metadata) {
        this.metadata = metadata;
    }

    public Optional<String> resolve(UUID user, Ids ids) {
        String imdb = ids.imdbId() == null || ids.imdbId().isBlank() ? null : ids.imdbId();
        if ("episode".equals(ids.type()) && ids.episodeLevelIds()) {
            var found = Optional.ofNullable(ids.tvdbId()).flatMap(t -> metadata.findEpisode(t.toString(), "tvdb_id"))
                    .or(() -> Optional.ofNullable(imdb).flatMap(i -> metadata.findEpisode(i, "imdb_id")));
            return found.map(f -> CanonicalKeys.of("episode", f.showTmdbId(), null, null, f.season(), f.episode()))
                    .or(() -> byTitle(user, ids));
        }
        String tmdbType = "movie".equals(ids.type()) ? "movie" : "tv";
        Integer tmdb = ids.tmdbId();
        if (tmdb == null && imdb != null) tmdb = metadata.findTitle(user, imdb, "imdb_id", tmdbType).orElse(null);
        if (tmdb == null && ids.tvdbId() != null) tmdb = metadata.findTitle(user, ids.tvdbId().toString(), "tvdb_id", tmdbType).orElse(null);
        return Optional.ofNullable(CanonicalKeys.of(ids.type(), tmdb, imdb, ids.tvdbId(), ids.season(), ids.episode())).or(() -> byTitle(user, ids));
    }

    /** Last resort for players that only know a file name (mpv): the top title match in the user's own metadata. */
    private Optional<String> byTitle(UUID user, Ids ids) {
        if (ids.title() == null || ids.title().isBlank()) return Optional.empty();
        boolean movie = "movie".equals(ids.type());
        return metadata.search(user, ids.title(), movie ? "movie" : "tv", null, null)
                .map(r -> r.path("results"))
                .filter(r -> !r.isEmpty())
                .map(r -> CanonicalKeys.of(ids.type(), r.get(0).get("id").asInt(), null, null, ids.season(), ids.episode()));
    }
}
