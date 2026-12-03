package com.streamsync;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamsync.stremio.WatchedBitField;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Fixture shared with packages/stremio-codec: videos 1 and 3 of 4 watched, written when video 3 was the anchor. */
class WatchedBitFieldTest {

    static final List<String> VIDEOS = List.of("tt1:1:1", "tt1:1:2", "tt1:1:3", "tt1:1:4");
    static final String FIXTURE = "tt1:1:3:3:eJxjBQAABgAG";

    @Test
    void decodesFromTheRightBecauseVideoIdsContainColons() {
        var bf = WatchedBitField.decode(FIXTURE, VIDEOS).orElseThrow();
        assertThat(bf.bits()).containsExactly(true, false, true, false);
    }

    @Test
    void realignsWhenAnEpisodeWasInsertedBeforeTheAnchor() {
        var withSpecial = List.of("tt1:0:1", "tt1:1:1", "tt1:1:2", "tt1:1:3", "tt1:1:4");
        var bf = WatchedBitField.decode(FIXTURE, withSpecial).orElseThrow();
        assertThat(bf.bits()).containsExactly(false, true, false, true, false);
    }

    @Test
    void refusesToGuessWhenTheAnchorIsGone() {
        assertThat(WatchedBitField.decode(FIXTURE, List.of("tt1:1:1", "tt1:1:2"))).isEmpty();
        assertThat(WatchedBitField.decode("garbage", VIDEOS)).isEmpty();
    }

    @Test
    void encodeRoundTripsAndAnchorsOnTheLastWatchedVideo() {
        var bf = WatchedBitField.decode(FIXTURE, VIDEOS).orElseThrow().with("tt1:1:4");
        String encoded = bf.encode();
        assertThat(encoded).startsWith("tt1:1:4:4:");
        assertThat(WatchedBitField.decode(encoded, VIDEOS).orElseThrow().bits()).containsExactly(true, false, true, true);
    }
}
