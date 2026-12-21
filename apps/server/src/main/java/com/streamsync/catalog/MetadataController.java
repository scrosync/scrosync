package com.streamsync.catalog;

import com.streamsync.ApiException;
import com.streamsync.catalog.MetadataService.Metadata;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/metadata")
class MetadataController {

    private final MetadataService metadata;

    MetadataController(MetadataService metadata) {
        this.metadata = metadata;
    }

    @GetMapping("/{type:movie|tv}/{tmdbId}")
    Metadata get(@PathVariable String type, @PathVariable int tmdbId) {
        return metadata.get(tmdbId, type).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "METADATA_NOT_FOUND"));
    }

    @GetMapping("/{type:movie|tv}/{tmdbId}/details")
    JsonNode details(@PathVariable String type, @PathVariable int tmdbId) {
        return metadata.details(tmdbId, type).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "METADATA_NOT_FOUND"));
    }

    @GetMapping("/tv/{tmdbId}/season/{season}/episode/{episode}")
    JsonNode episode(@PathVariable int tmdbId, @PathVariable int season, @PathVariable int episode) {
        return metadata.episode(tmdbId, season, episode).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "EPISODE_NOT_FOUND"));
    }

    /** IMDb id -> TMDB id, for imports (IMDb CSV) that only carry tt ids. */
    @GetMapping("/find/{imdbId:tt\\d+}")
    java.util.Map<String, Integer> find(@PathVariable String imdbId, @RequestParam(defaultValue = "movie") String type) {
        if (!type.matches("movie|tv")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE");
        return metadata.findTitle(imdbId, "imdb_id", type).map(id -> java.util.Map.of("tmdbId", id))
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND"));
    }

    @GetMapping("/search")
    JsonNode search(@RequestParam String q, @RequestParam(defaultValue = "multi") String type,
                    @RequestParam(required = false) String language, @RequestParam(required = false) Integer year) {
        if (!type.matches("movie|tv|multi")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE");
        // Regional fallbacks (en-IN, hi-IN, kn-IN, ta-IN) come from the client resolver.
        if (language != null && !language.matches("[a-z]{2}-[A-Z]{2}")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_LANGUAGE");
        return metadata.search(q, type, language, year).orElseThrow(() -> new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "TMDB_NOT_CONFIGURED"));
    }

    @GetMapping("/people")
    JsonNode people(@RequestParam String q, @RequestParam(required = false) String language) {
        if (q.isBlank()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_QUERY");
        if (language != null && !language.matches("[a-z]{2}-[A-Z]{2}")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_LANGUAGE");
        return metadata.searchPeople(q, language).orElseThrow(() -> new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "TMDB_NOT_CONFIGURED"));
    }

    /** Numeric id is TMDB's, Q-id is Wikidata's; the pattern rejects anything else before a handler is chosen. */
    @GetMapping("/people/{id:\\d+|Q\\d+}")
    JsonNode person(@PathVariable String id, @RequestParam(required = false) String language) {
        if (language != null && !language.matches("[a-z]{2}-[A-Z]{2}")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_LANGUAGE");
        return metadata.person(id, language).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "PERSON_NOT_FOUND"));
    }

    @GetMapping("/trending")
    JsonNode trending() {
        return metadata.trending();
    }
}
