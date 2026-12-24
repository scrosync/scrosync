package com.scrosync.sync;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Same rules as packages/core/src/ids.ts. */
class CanonicalKeysTest {

    @ParameterizedTest
    @ValueSource(strings = {"movie:tmdb:0", "movie:tmdb:2147483647", "show:tvdb:121361", "show:imdb:tt0944947:s1:e2", "show:tmdb:1399:s2147483647:e0"})
    void parsesKeysWhoseNumbersFit(String key) {
        assertThat(CanonicalKeys.parse(key)).isNotNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"movie:tmdb:2147483648", "movie:tmdb:99999999999999999999", "movie:tmdb:abc", "movie:tmdb:-1", "show:tvdb:2147483648:s1:e1",
            "show:tmdb:1399:s2147483648:e1", "show:tmdb:1399:s1:e99999999999", "tmdb:movie:603", "movie:imdb:tt1234567890123", "movie:imdb:0133093", ""})
    void refusesKeysWhoseNumbersDoNotFit(String key) {
        assertThat(CanonicalKeys.parse(key)).isNull();
    }

    @Test
    void neverBuildsAKeyItCannotParse() {
        assertThat(CanonicalKeys.of("movie", 603, "tt0133093", null, null, null)).isEqualTo("movie:tmdb:603");
        assertThat(CanonicalKeys.of("episode", 1399, null, null, -1, 2)).isNull();
        assertThat(CanonicalKeys.of("movie", -5, null, null, null, null)).isNull();
        // Media servers store whatever the user typed as an IMDb id.
        assertThat(CanonicalKeys.of("movie", null, "https://www.imdb.com/title/tt0111161", null, null, null)).isNull();
        assertThat(CanonicalKeys.of("movie", null, "tt0111161-the-shawshank", 7, null, null)).isEqualTo("movie:tvdb:7");
    }
}
