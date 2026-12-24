package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Action;
import com.scrosync.sync.ScrobbleService.Result;
import com.scrosync.sync.ScrobbleService.Scrobble;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import tools.jackson.databind.JsonNode;

/** What connectors hand to ScrobbleService.apply on every sync. */
class ImportTest extends ApiTest {

    private static final OffsetDateTime NOVEMBER = OffsetDateTime.parse("2026-11-01T10:00:00Z");

    @Autowired
    ScrobbleService scrobbles;

    @Test
    void largeImportsStayPageableAndARepeatWritesNothing() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        // As Jellyfin sends it: seven fractional digits.
        var played = OffsetDateTime.parse("2026-11-01T10:00:00.1234567Z");
        List<Scrobble> library = new ArrayList<>();
        for (int i = 1; i <= 250; i++) library.add(play("jellyfin", "movie:tmdb:" + i, played.plusHours(i)));
        for (int i = 1; i <= 250; i++) library.add(play("jellyfin", "show:tmdb:7:s1:e" + i, played.plusHours(i)));
        library.add(new Scrobble("plex", "movie:tmdb:901", Action.WATCHED, 100.0, null, "No date", "unknown"));
        library.add(new Scrobble("plex", "show:tmdb:8:s1:e1", Action.PAUSE, 40.0, null, "No date", "unknown"));
        library.add(new Scrobble("jellyfin", "show:tmdb:8:s1:e2", Action.PAUSE, 60.0, played, "Resume", "exact"));

        assertThat(scrobbles.apply(user, library)).hasSize(503).extracting(Result::status).containsOnly("RECORDED");
        assertThat(state(access, "movie:tmdb:250").get("playCount").asInt()).isEqualTo(1);

        // Other devices read it page by page; the page limit is 500 and one revision is never split.
        long since = 0;
        int rows = 0;
        for (boolean more = true; more;) {
            var page = call("GET", "/api/v1/sync/pull?limit=500&sinceRev=" + since, access, null).body();
            int size = page.get("watchEvents").size() + page.get("mediaStates").size();
            assertThat(size).isLessThanOrEqualTo(600);
            rows += size;
            since = page.get("toRev").asLong();
            more = page.get("hasMore").asBoolean();
        }
        assertThat(rows).isEqualTo(2 * 503);

        // The viewer started that resume point again from the beginning: worth one write, not one per sync.
        library.set(502, new Scrobble("jellyfin", "show:tmdb:8:s1:e2", Action.PAUSE, 10.0, played.plusHours(1), "Resume", "exact"));
        library.set(501, new Scrobble("plex", "show:tmdb:8:s1:e1", Action.PAUSE, 10.0, null, "No date", "unknown"));
        scrobbles.apply(user, library);
        long rev = rev(access);
        // Undated resume points have no time to compare, so their age must not matter either.
        db.sql("UPDATE watch_events SET watched_at = watched_at - interval '3 days' WHERE user_id = :user AND timestamp_precision = 'unknown'").param("user", user).update();
        List<Result> again = new ArrayList<>();
        assertThat(queries(() -> again.addAll(scrobbles.apply(user, library)))).isLessThanOrEqualTo(5);
        assertThat(again).hasSize(503).extracting(Result::status).doesNotContain("RECORDED");
        assertThat(rev(access)).isEqualTo(rev);
    }

    @Test
    void oneBatchCanReportATitleTwice() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        // The same film in two libraries of one server, and a second viewing.
        var results = scrobbles.apply(user, List.of(play("plex", "movie:tmdb:1", NOVEMBER), play("plex", "movie:tmdb:1", NOVEMBER.plusSeconds(5)),
                play("plex", "movie:tmdb:1", NOVEMBER.plusDays(2))));
        assertThat(results).extracting(Result::status).containsExactly("RECORDED", "DEDUPED", "RECORDED");
        assertThat(state(access, "movie:tmdb:1").get("playCount").asInt()).isEqualTo(2);
    }

    @Test
    void aKnownPlayStillClosesTheOpenSessionOfItsSource() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        var known = play("plex", "movie:tmdb:1", NOVEMBER);
        scrobbles.apply(user, List.of(known));
        scrobbles.scrobble(user, Scrobble.live("plex", "movie:tmdb:1", Action.START, 5.0, null));
        scrobbles.scrobble(user, Scrobble.live("kodi", "movie:tmdb:1", Action.START, 5.0, null));

        assertThat(scrobbles.apply(user, List.of(known)).getFirst().status()).isEqualTo("DEDUPED");
        assertThat(openSessions(access)).containsExactly("kodi");
        assertThat(state(access, "movie:tmdb:1").get("playCount").asInt()).isEqualTo(1);
    }

    @Test
    void playsOlderThanAnUnwatchStayRemoved() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        List<Scrobble> tracker = List.of(play("trakt", "movie:tmdb:702", NOVEMBER),
                new Scrobble("anilist", "show:tmdb:7:s1:e1", Action.WATCHED, 100.0, NOVEMBER, "Show", "unknown"),
                new Scrobble("trakt", "show:tmdb:7:s1:e2", Action.PAUSE, 40.0, NOVEMBER, "Show", "exact"),
                new Scrobble("plex", "movie:tmdb:703", Action.WATCHED, 100.0, null, "No date", "unknown"));
        scrobbles.apply(user, tracker);
        unwatch(access, "movie:tmdb:702", "show:tmdb:7:s1:e1", "show:tmdb:7:s1:e2", "movie:tmdb:703");
        long rev = rev(access);

        scrobbles.apply(user, tracker);
        assertThat(rev(access)).isEqualTo(rev);
        assertThat(call("GET", "/api/v1/library/stats", access, null).body().get("plays").asInt()).isZero();

        // AniList dates the whole show: another episode must not bring this one back.
        scrobbles.apply(user, List.of(new Scrobble("anilist", "show:tmdb:7:s1:e1", Action.WATCHED, 100.0, OffsetDateTime.now().plusMinutes(1), "Show", "unknown")));
        // Putting the title back on the watchlist does not bring the play back either.
        scrobbles.watchlist(user, "movie:tmdb:702", true);
        scrobbles.apply(user, tracker);
        assertThat(call("GET", "/api/v1/library/stats", access, null).body().get("plays").asInt()).isZero();
        assertThat(state(access, "movie:tmdb:702").get("status").asString()).isEqualTo("plan_to_watch");

        // A newer play counts, also from Stremio, which dates its films but marks them unknown.
        scrobbles.apply(user, List.of(play("trakt", "movie:tmdb:702", OffsetDateTime.now().plusMinutes(1)),
                new Scrobble("stremio", "movie:tmdb:703", Action.WATCHED, 100.0, OffsetDateTime.now().plusMinutes(1), "Film", "unknown")));
        assertThat(state(access, "movie:tmdb:702").get("status").asString()).isEqualTo("completed");
        assertThat(state(access, "movie:tmdb:702").get("playCount").asInt()).isEqualTo(1);
        assertThat(state(access, "movie:tmdb:703").get("status").asString()).isEqualTo("completed");
    }

    @Test
    void oldPlaysOfAWatchlistedTitleStillEnterTheHistory() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        scrobbles.watchlist(user, "movie:tmdb:1", true);
        assertThat(scrobbles.apply(user, List.of(play("trakt", "movie:tmdb:1", NOVEMBER))).getFirst().status()).isEqualTo("RECORDED");
        assertThat(call("GET", "/api/v1/library/stats", access, null).body().get("plays").asInt()).isEqualTo(1);
        assertThat(state(access, "movie:tmdb:1").get("status").asString()).isEqualTo("plan_to_watch");
    }

    @Test
    void leavingTheWatchlistOrUndoingAMarkIsNotAnUnwatch() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        scrobbles.watchlist(user, "movie:tmdb:1", true);
        scrobbles.watchlist(user, "movie:tmdb:1", false);
        // Marked by mistake, then Undo in the app: the play is removed and the title pinned.
        var marked = OffsetDateTime.now();
        push(access, Map.of("deviceId", "phone", "watchEvents", List.of(Map.of("clientEventId", "oops", "canonicalKey", "movie:tmdb:2", "provider", "manual",
                "status", "completed", "watchedAt", marked.toString(), "updatedAt", marked.toString()))));
        unwatch(access, "movie:tmdb:2");
        // A play that was really there and removed.
        scrobbles.apply(user, List.of(play("trakt", "movie:tmdb:3", NOVEMBER)));
        unwatch(access, "movie:tmdb:3");

        // A tracker that got the mark before the undo reports it back.
        assertThat(scrobbles.apply(user, List.of(play("trakt", "movie:tmdb:2", marked))).getFirst().status()).isEqualTo("IGNORED_UNWATCHED");
        // Media servers get "unplayed" only for the last one, and only its old play stays away.
        assertThat(scrobbles.manuallyUnwatched(user)).containsOnlyKeys("movie:tmdb:3");
        var results = scrobbles.apply(user, List.of(play("trakt", "movie:tmdb:1", NOVEMBER), play("trakt", "movie:tmdb:2", NOVEMBER), play("trakt", "movie:tmdb:3", NOVEMBER)));
        assertThat(results).extracting(Result::status).containsExactly("RECORDED", "RECORDED", "IGNORED_UNWATCHED");
    }

    @Test
    void aServerWithAWrongClockCannotDateAPlayYearsAhead() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        var fromTheFuture = play("jellyfin", "show:tmdb:7:s1:e1", OffsetDateTime.parse("2090-01-01T00:00:00Z"));
        scrobbles.apply(user, List.of(fromTheFuture));
        long rev = rev(access);
        scrobbles.apply(user, List.of(play("jellyfin", "show:tmdb:7:s1:e1", OffsetDateTime.parse("2090-01-01T00:00:00Z"))));
        assertThat(rev(access)).isEqualTo(rev);
        assertThat(OffsetDateTime.parse(state(access, "show:tmdb:7:s1:e1").get("lastWatchedAt").asString())).isBefore(OffsetDateTime.now().plusMinutes(1));
    }

    @Test
    void aServerThatDatesAPlayByItsStartOrLaterMatchesItsWebhook() throws Exception {
        String access = accessToken();
        UUID user = userId(access);
        scrobbles.scrobble(user, Scrobble.live("jellyfin", "movie:tmdb:1", Action.START, 0.0, null));
        scrobbles.scrobble(user, Scrobble.live("jellyfin", "movie:tmdb:1", Action.STOP, 100.0, null));
        scrobbles.apply(user, List.of(play("jellyfin", "movie:tmdb:1", OffsetDateTime.now().minusHours(2))));
        assertThat(state(access, "movie:tmdb:1").get("playCount").asInt()).isEqualTo(1);
        // Plex dates it when the credits end, minutes after Tautulli reported it as watched.
        scrobbles.apply(user, List.of(play("jellyfin", "movie:tmdb:1", OffsetDateTime.now().plusMinutes(20))));
        assertThat(state(access, "movie:tmdb:1").get("playCount").asInt()).isEqualTo(1);
        // Yesterday's play is another viewing.
        scrobbles.apply(user, List.of(play("jellyfin", "movie:tmdb:1", OffsetDateTime.now().minusHours(30))));
        assertThat(state(access, "movie:tmdb:1").get("playCount").asInt()).isEqualTo(2);
    }

    private static Scrobble play(String source, String key, OffsetDateTime at) {
        return new Scrobble(source, key, Action.WATCHED, 100.0, at, "Title", "exact");
    }

    private long rev(String access) throws Exception {
        return pullAll(access).get("currentRev").asLong();
    }

    private List<String> openSessions(String access) throws Exception {
        List<String> out = new ArrayList<>();
        for (JsonNode e : pullAll(access).get("watchEvents")) {
            if (e.get("status").asString().equals("in_progress") && !e.get("deleted").asBoolean()) out.add(e.get("provider").asString());
        }
        return out;
    }
}
