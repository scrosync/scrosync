package com.scrosync.integrations;

import com.scrosync.catalog.MetadataService;
import com.scrosync.sync.CanonicalKeys;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

/**
 * Turns what a player reports into a canonical key, preferring TMDB ids so every source lands on the same key.
 * Media servers report EPISODE-level ids in webhooks. Those do not name the show, so its exact title has to.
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
        return byIds(user, ids).or(() -> byTitle(user, ids, false));
    }

    /** For players that may only know a file name (mpv): without an exact title, the best partial match. */
    public Optional<String> resolveLoosely(UUID user, Ids ids) {
        return byIds(user, ids).or(() -> byTitle(user, ids, true));
    }

    private Optional<String> byIds(UUID user, Ids ids) {
        if ("episode".equals(ids.type()) && ids.episodeLevelIds()) return Optional.empty();
        String imdb = ids.imdbId() == null || ids.imdbId().isBlank() ? null : ids.imdbId();
        String tmdbType = "movie".equals(ids.type()) ? "movie" : "tv";
        Integer tmdb = ids.tmdbId();
        if (tmdb == null && imdb != null) tmdb = metadata.findTitle(user, imdb, "imdb_id", tmdbType).orElse(null);
        if (tmdb == null && ids.tvdbId() != null) tmdb = metadata.findTitle(user, ids.tvdbId().toString(), "tvdb_id", tmdbType).orElse(null);
        return Optional.ofNullable(CanonicalKeys.of(ids.type(), tmdb, imdb, ids.tvdbId(), ids.season(), ids.episode()));
    }

    /** Last resort, in the user's own metadata. Two titles with the same name stay unresolved unless a guess is wanted. */
    private Optional<String> byTitle(UUID user, Ids ids, boolean guess) {
        if (ids.title() == null || ids.title().isBlank()) return Optional.empty();
        boolean movie = "movie".equals(ids.type());
        String title = ids.title().strip();
        // Exact matches come first.
        var found = metadata.search(user, title, movie ? "movie" : "tv", null, null).map(r -> r.path("results").valueStream().toList()).orElse(List.of());
        var exact = found.stream().filter(r -> title.equalsIgnoreCase(r.path(movie ? "title" : "name").asString())).toList();
        return (guess ? found.stream().findFirst() : exact.size() == 1 ? exact.stream().findFirst() : Optional.<JsonNode>empty())
                .map(r -> CanonicalKeys.of(ids.type(), r.get("id").asInt(), null, null, ids.season(), ids.episode()));
    }
}
