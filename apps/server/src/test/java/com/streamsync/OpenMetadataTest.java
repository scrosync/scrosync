package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamsync.catalog.MetadataService.Episode;
import com.streamsync.catalog.OpenMetadata;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** Keyless metadata fallback (Wikidata + TVmaze) against canned responses shaped like the live APIs. */
class OpenMetadataTest {

    private static final OpenMetadata OPEN = new OpenMetadata(true, "https://example.invalid/ops", "", UpstreamStub.baseUrl() + "/w/api.php",
            UpstreamStub.baseUrl() + "/tvmaze", JsonMapper.builder().build());

    private static String str(String prop, String value) {
        return "\"%s\":[{\"rank\":\"normal\",\"mainsnak\":{\"datavalue\":{\"value\":\"%s\"}}}]".formatted(prop, value);
    }

    private static String time(String prop, String... timesAndPrecisions) {
        var claims = new StringBuilder();
        for (int i = 0; i < timesAndPrecisions.length; i += 2) {
            if (i > 0) claims.append(',');
            claims.append("{\"rank\":\"normal\",\"mainsnak\":{\"datavalue\":{\"value\":{\"time\":\"%s\",\"precision\":%s}}}}"
                    .formatted(timesAndPrecisions[i], timesAndPrecisions[i + 1]));
        }
        return "\"%s\":[%s]".formatted(prop, claims);
    }

    private static String entity(String id, String label, String... claims) {
        return "\"%s\":{\"labels\":{\"en\":{\"value\":\"%s\"}},\"claims\":{%s}}".formatted(id, label, String.join(",", claims));
    }

    private static final String FILM = entity("Q1", "Inception", str("P4947", "27205"), str("P345", "tt1375666"),
            time("P577", "+2010-07-16T00:00:00Z", "11", "+2010-07-08T00:00:00Z", "11"),
            "\"P2047\":[{\"mainsnak\":{\"datavalue\":{\"value\":{\"amount\":\"+148\",\"unit\":\"http://www.wikidata.org/entity/Q7727\"}}}}]");
    private static final String BOOK = entity("Q2", "Inception");
    private static final String SERIES = entity("Q3", "Game of Thrones", str("P4983", "1399"), str("P345", "tt0944947"),
            str("P4835", "121361"), time("P580", "+2011-00-00T00:00:00Z", "9"));

    @BeforeAll
    static void stubs() {
        UpstreamStub.ROUTES.put("GET /w/api.php", (q, b) -> {
            if (q.contains("action=wbsearchentities")) return "{\"search\":[{\"id\":\"Q1\"},{\"id\":\"Q2\"},{\"id\":\"Q3\"}]}";
            if (q.contains("ids=Q1|Q2|Q3")) return "{\"entities\":{" + FILM + "," + BOOK + "," + SERIES + "}}";
            if (q.contains("haswbstatement:P4983=1399") || q.contains("haswbstatement:P345=tt0944947")) return "{\"query\":{\"search\":[{\"title\":\"Q3\"}]}}";
            if (q.contains("haswbstatement:P4947=27205")) return "{\"query\":{\"search\":[{\"title\":\"Q1\"}]}}";
            if (q.contains("list=search")) return "{\"query\":{\"search\":[]}}";
            if (q.contains("ids=Q3")) return "{\"entities\":{" + SERIES + "}}";
            if (q.contains("ids=Q1")) return "{\"entities\":{" + FILM + "}}";
            return null;
        });
        UpstreamStub.route("GET /tvmaze/lookup/shows", "{\"id\":82}");
        UpstreamStub.route("GET /tvmaze/shows/82", """
                {"id":82,"name":"Game of Thrones","runtime":60,"premiered":"2011-04-17","genres":["Drama"],
                 "image":{"medium":"https://static.tvmaze.com/poster.jpg"},
                 "_embedded":{"episodes":[{"season":1,"number":1,"name":"Winter is Coming","airdate":"2011-04-17","runtime":60},
                                          {"season":1,"number":null,"name":"Inside the Episode","airdate":""}],
                              "nextepisode":null}}""");
    }

    @Test
    void searchKeepsOnlyItemsWithATmdbIdInTmdbShape() {
        var movies = OPEN.search("Inception", "movie", "en-US").path("results");
        assertThat(movies).hasSize(1);
        assertThat(movies.get(0).path("id").asInt()).isEqualTo(27205);
        assertThat(movies.get(0).path("title").asString()).isEqualTo("Inception");
        assertThat(movies.get(0).path("release_date").asString()).isEqualTo("2010-07-08"); // earliest release

        var multi = OPEN.search("Inception", "multi", "en-US").path("results");
        assertThat(multi).hasSize(2);
        assertThat(multi.get(1).path("media_type").asString()).isEqualTo("tv");
        assertThat(multi.get(1).path("first_air_date").asString()).isEqualTo("2011"); // year-precision date
    }

    @Test
    void showMetadataComesFromWikidataIdsAndTvmazeEpisodes() {
        var m = OPEN.fetch(1399, "tv").orElseThrow();
        assertThat(m.imdbId()).isEqualTo("tt0944947");
        assertThat(m.tvdbId()).isEqualTo(121361);
        assertThat(m.posterPath()).isEqualTo("https://static.tvmaze.com/poster.jpg");
        assertThat(m.runtimeMins()).isEqualTo(60);
        assertThat(m.genres()).containsExactly("Drama");
        assertThat(m.episodes()).containsExactly(new Episode(1, 1, "2011-04-17", "Winter is Coming", 60)); // special skipped
        assertThat(m.nextEpisode()).isNull();
    }

    @Test
    void movieMetadataAndIdLookups() {
        var m = OPEN.fetch(27205, "movie").orElseThrow();
        assertThat(List.of(m.title(), m.imdbId(), m.releaseDate())).containsExactly("Inception", "tt1375666", "2010-07-08");
        assertThat(m.runtimeMins()).isEqualTo(148);
        assertThat(OPEN.fetch(999, "movie")).isEmpty();

        assertThat(OPEN.findTitle("tt0944947", "imdb_id", "tv")).contains(1399);
        assertThat(OPEN.findTitle("tt0944947", "imdb_id", "movie")).isEqualTo(Optional.empty());
    }

    @Test
    void aRateLimitedCallIsRetriedOnceAfterRetryAfter() {
        var calls = new AtomicInteger();
        UpstreamStub.ROUTES.put("GET /limited/w/api.php", (q, b) -> calls.getAndIncrement() == 0 ? "!429" : "{\"query\":{\"search\":[]}}");
        var open = new OpenMetadata(true, "https://example.invalid/ops", "", UpstreamStub.baseUrl() + "/limited/w/api.php",
                UpstreamStub.baseUrl() + "/tvmaze", JsonMapper.builder().build());
        assertThat(open.findTitle("tt1", "imdb_id", "movie")).isEmpty();
        assertThat(calls.get()).isEqualTo(2);
    }
}
