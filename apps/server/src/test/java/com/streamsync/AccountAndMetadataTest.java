package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class AccountAndMetadataTest extends ApiTest {

    @Test
    void switchingToE2eeDropsPlaintextAndBumpsTheRevision() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        String salt = Base64.getEncoder().encodeToString(new byte[16]);

        var put = call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "E2EE", "e2eeSalt", salt));
        assertThat(put.status()).isEqualTo(204);

        var account = call("GET", "/api/v1/account", access, null).body();
        assertThat(account.get("privacyMode").asString()).isEqualTo("E2EE");
        assertThat(account.get("e2eeSalt").asString()).isEqualTo(salt);
        var pulled = pullAll(access);
        assertThat(pulled.get("mediaStates").size()).isZero();
        assertThat(pulled.get("currentRev").asLong()).isEqualTo(2);
    }

    @Test
    void settingTheSaltInTheSameModeKeepsDataAndTheSaltIsSetOnce() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        String first = Base64.getEncoder().encodeToString(new byte[16]);
        String second = Base64.getEncoder().encodeToString(new byte[] {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16});

        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "HYBRID", "e2eeSalt", first)).status()).isEqualTo(204);
        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "HYBRID", "e2eeSalt", second)).status()).isEqualTo(204);

        assertThat(call("GET", "/api/v1/account", access, null).body().get("e2eeSalt").asString()).isEqualTo(first);
        var pulled = pullAll(access);
        assertThat(pulled.get("mediaStates").size()).isEqualTo(1);
        assertThat(pulled.get("currentRev").asLong()).isEqualTo(1);
    }

    @Test
    void showMetadataIsFetchedOnceThenServedFromTheCache() throws Exception {
        String access = accessToken();
        int before = TmdbStub.REQUESTS.get();
        var show = call("GET", "/api/v1/metadata/tv/1399", access, null);
        assertThat(show.status()).isEqualTo(200);
        assertThat(show.body().get("imdbId").asString()).isEqualTo("tt0944947");
        assertThat(show.body().get("episodes").size()).isEqualTo(7);
        assertThat(show.body().get("episodes").get(1).get("stillPath").asString()).isEqualTo("/s1e1.jpg");
        assertThat(show.body().get("episodes").get(1).get("overview").asString()).isEqualTo("Ned is asked to serve.");
        assertThat(show.body().get("nextEpisode").get("airDate").asString()).isEqualTo("2099-01-01");
        int fetched = TmdbStub.REQUESTS.get() - before;
        assertThat(fetched).isEqualTo(2);

        assertThat(call("GET", "/api/v1/metadata/tv/1399", access, null).body().get("title").asString()).isEqualTo("Game of Thrones");
        assertThat(TmdbStub.REQUESTS.get() - before).isEqualTo(fetched);

        assertThat(call("GET", "/api/v1/metadata/tv/999999", access, null).status()).isEqualTo(404);
    }

    @Test
    void placeholderEpisodeNamesFallBackToTheShowsOwnLanguage() throws Exception {
        var show = call("GET", "/api/v1/metadata/tv/1401", accessToken(), null).body();
        assertThat(show.get("episodes").get(0).get("name").asString()).isEqualTo("첫 만남");
        assertThat(show.get("episodes").get(0).get("overview").asString()).isEqualTo("두 사람이 만난다.");
        assertThat(show.get("episodes").get(1).get("name").asString()).isEqualTo("Episode 2");
    }

    @Test
    void titleAndEpisodeDetailsCarryCastCrewAndTrailer() throws Exception {
        String access = accessToken();
        var d = call("GET", "/api/v1/metadata/tv/1399/details", access, null).body();
        assertThat(d.get("rating").asDouble()).isEqualTo(8.5);
        assertThat(d.get("certification").asString()).isEqualTo("TV-MA");
        assertThat(d.get("trailer").asString()).isEqualTo("real");
        assertThat(d.get("companies").get(0).asString()).isEqualTo("HBO");
        assertThat(d.get("crew").get(0).get("role").asString()).isEqualTo("Creator");
        assertThat(d.get("cast").get(0).get("role").asString()).isEqualTo("Tyrion Lannister");
        assertThat(d.get("cast").get(0).get("episodes").asInt()).isEqualTo(67);
        assertThat(d.get("ratings").get(0).get("value").asString()).isEqualTo("9.2/10");
        assertThat(d.get("ratings").get(0).get("votes").asString()).isEqualTo("2,400,000");
        assertThat(d.get("ratings").get(1).get("source").asString()).isEqualTo("Rotten Tomatoes");
        assertThat(d.get("ratings").size()).isEqualTo(2);
        assertThat(d.get("awards").asString()).isEqualTo("Won 59 Primetime Emmys.");

        var e = call("GET", "/api/v1/metadata/tv/1399/season/1/episode/1", access, null).body();
        assertThat(e.get("overview").asString()).isEqualTo("Ned is asked to serve.");
        assertThat(e.get("crew").size()).isEqualTo(1);
        assertThat(e.get("guest_stars").get(0).get("role").asString()).isEqualTo("Wight");
        assertThat(call("GET", "/api/v1/metadata/tv/1399/season/9/episode/9", access, null).status()).isEqualTo(404);
    }

    @Test
    void searchPassesARegionalLanguageAndRejectsAMalformedOne() throws Exception {
        String access = accessToken();
        assertThat(call("GET", "/api/v1/metadata/search?q=The%20Matrix&type=movie", access, null).body().get("results").get(0).get("id").asInt()).isEqualTo(603);
        assertThat(call("GET", "/api/v1/metadata/search?q=x&type=movie&language=hindi", access, null).status()).isEqualTo(400);
    }

    @Test
    void peopleSearchPersonCreditsAndTrendingShapeTheSearchTab() throws Exception {
        String access = accessToken();

        var people = call("GET", "/api/v1/metadata/people?q=Brad%20Pitt", access, null);
        assertThat(people.status()).isEqualTo(200);
        var brad = people.body().get("results").get(0);
        assertThat(brad.get("id").asString()).isEqualTo("287");
        assertThat(brad.get("name").asString()).isEqualTo("Brad Pitt");
        assertThat(brad.get("profile_path").asString()).isEqualTo("/kU3B75.jpg");
        assertThat(brad.get("known_for").asString()).isEqualTo("Acting");
        assertThat(brad.get("known_for_titles").size()).isEqualTo(2);
        assertThat(brad.get("known_for_titles").get(0).asString()).isEqualTo("Fight Club");

        var person = call("GET", "/api/v1/metadata/people/287", access, null);
        assertThat(person.status()).isEqualTo(200);
        assertThat(person.body().get("id").asString()).isEqualTo("287");
        assertThat(person.body().get("biography").asString()).isEqualTo("Brad Pitt is an American actor.");
        var credits = person.body().get("credits");
        assertThat(credits.size()).isEqualTo(3); // Sound job dropped, crew duplicate of the cast entry dropped
        assertThat(List.of(credits.get(0).get("title").asString(), credits.get(0).get("role").asString()))
                .containsExactly("Game of Thrones", "Himself"); // newest first
        assertThat(credits.get(1).get("role").asString()).isEqualTo("Tyler Durden");
        assertThat(List.of(credits.get(2).get("title").asString(), credits.get(2).get("role").asString()))
                .containsExactly("The Matrix", "Director");
        assertThat(credits.get(2).get("date").asString()).isEqualTo("1999-03-30");

        assertThat(call("GET", "/api/v1/metadata/people/999999", access, null).status()).isEqualTo(404);
        assertThat(call("GET", "/api/v1/metadata/people/abc", access, null).status()).isEqualTo(404);
        assertThat(call("GET", "/api/v1/metadata/people?q=", access, null).status()).isEqualTo(400);
        assertThat(call("GET", "/api/v1/metadata/people?q=x&language=hindi", access, null).status()).isEqualTo(400);

        var trending = call("GET", "/api/v1/metadata/trending", access, null);
        assertThat(trending.status()).isEqualTo(200);
        assertThat(trending.body().get("results").size()).isEqualTo(2); // person row dropped
        assertThat(trending.body().get("results").get(0).get("media_type").asString()).isEqualTo("movie");
    }

    @Test
    void exportReturnsTheAccountInTheBackupFormatAndFindMapsImdbToTmdb() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(Map.of("canonicalKey", "movie:tmdb:603", "status", "completed",
                "updatedAt", Instant.now().toString()))));
        var export = call("GET", "/api/v1/export/json", access, null);
        assertThat(export.status()).isEqualTo(200);
        assertThat(export.body().get("format").asString()).isEqualTo("streamsync");
        assertThat(export.body().get("mediaStates").get(0).get("canonicalKey").asString()).isEqualTo("movie:tmdb:603");
        assertThat(call("GET", "/api/v1/export/json", null, null).status()).isEqualTo(401);

        assertThat(call("GET", "/api/v1/metadata/find/tt0133093?type=movie", access, null).body().get("tmdbId").asInt()).isEqualTo(603);
        assertThat(call("GET", "/api/v1/metadata/find/tt0000001?type=movie", access, null).status()).isEqualTo(404);
    }
}
