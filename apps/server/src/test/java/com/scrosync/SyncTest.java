package com.scrosync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;
import java.util.stream.LongStream;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

class SyncTest extends ApiTest {

    static Map<String, Object> event(String id, String status, double progress, String precision, String watchedAt) {
        return Map.of("clientEventId", id, "provider", "netflix", "status", status, "progressPct", progress,
                "timestampPrecision", precision, "watchedAt", watchedAt, "updatedAt", Instant.now().toString());
    }

    static Map<String, Object> state(String key, String status, int playCount, String manualOverrideAt, String lastWatchedAt) {
        var s = new HashMap<String, Object>(Map.of("canonicalKey", key, "mediaType", "movie", "status", status,
                "playCount", playCount, "lastWatchedAt", lastWatchedAt, "updatedAt", Instant.now().toString()));
        if (manualOverrideAt != null) s.put("manualOverrideAt", manualOverrideAt);
        return s;
    }

    static Instant instant(JsonNode node) {
        return OffsetDateTime.parse(node.asString()).toInstant();
    }

    @Test
    void concurrentPushesProduceGapFreeRevisions() throws Exception {
        String access = accessToken();
        int n = 24;
        List<Long> revs = new ArrayList<>();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var futures = IntStream.range(0, n).mapToObj(i -> pool.submit(() -> push(access, Map.of(
                    "deviceId", "device-" + (i % 3),
                    "watchEvents", List.of(event("ev-" + i, "completed", 100, "exact", "2026-12-01T20:00:00Z"))))
                    .body().get("rev").asLong())).toList();
            for (var f : futures) revs.add(f.get());
        }
        List<Long> expected = LongStream.rangeClosed(1, n).boxed().toList();
        assertThat(revs).containsExactlyInAnyOrderElementsOf(expected);

        // A paged pull walks every revision exactly once, in order, never splitting a revision.
        long since = 0;
        int pages = 0;
        boolean more = true;
        List<Long> pulled = new ArrayList<>();
        while (more) {
            var page = call("GET", "/api/v1/sync/pull?sinceRev=" + since + "&limit=5", access, null).body();
            assertThat(page.get("fromRev").asLong()).isEqualTo(since);
            for (var e : page.get("watchEvents")) {
                assertThat(e.get("syncRev").asLong()).isGreaterThan(since).isLessThanOrEqualTo(page.get("toRev").asLong());
                pulled.add(e.get("syncRev").asLong());
            }
            since = page.get("toRev").asLong();
            more = page.get("hasMore").asBoolean();
            pages++;
        }
        assertThat(pulled).containsExactlyElementsOf(expected);
        assertThat(since).isEqualTo(n);
        assertThat(pages).isEqualTo(5);
    }

    @Test
    void watchEventMergeKeepsCompletedAndExactTimestamps() throws Exception {
        String access = accessToken();
        // Netflix: day-only completed play.
        push(access, Map.of("deviceId", "d", "watchEvents", List.of(event("nf-1", "completed", 100, "day_only", "2026-12-01T00:00:00Z"))));
        // Jellyfin: exact timestamp for the same play, but an earlier progress snapshot.
        push(access, Map.of("deviceId", "d", "watchEvents", List.of(event("nf-1", "in_progress", 40, "exact", "2026-12-01T21:13:00Z"))));
        // A later day-only replay cannot replace the exact timestamp.
        push(access, Map.of("deviceId", "d", "watchEvents", List.of(event("nf-1", "completed", 100, "day_only", "2026-12-02T00:00:00Z"))));

        var events = pullAll(access).get("watchEvents");
        assertThat(events.size()).isEqualTo(1);
        var e = events.get(0);
        assertThat(e.get("status").asString()).isEqualTo("completed");
        assertThat(e.get("progressPct").asDouble()).isEqualTo(100.0);
        assertThat(e.get("timestampPrecision").asString()).isEqualTo("exact");
        assertThat(instant(e.get("watchedAt"))).isEqualTo(Instant.parse("2026-12-01T21:13:00Z"));
        assertThat(e.get("syncRev").asLong()).isEqualTo(3);
    }

    @Test
    void canonicalStateFollowsLatticeUnlessManuallyOverridden() throws Exception {
        String access = accessToken();
        String key = "tmdb:movie:603";
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(state(key, "completed", 1, null, "2026-12-01T22:00:00Z"))));
        // A stale automated in_progress cannot downgrade completed.
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(state(key, "in_progress", 1, null, "2026-11-30T22:00:00Z"))));
        assertThat(status(access, key)).isEqualTo("completed");

        // The user unmarks it: manual edits beat the lattice.
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(state(key, "in_progress", 0, "2026-12-02T09:00:00Z", "2026-12-01T22:00:00Z"))));
        assertThat(status(access, key)).isEqualTo("in_progress");
        assertThat(row(access, key).get("playCount").asInt()).isZero();

        // A replay of the old automated state cannot undo the manual edit...
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(state(key, "completed", 1, null, "2026-12-01T22:00:00Z"))));
        assertThat(status(access, key)).isEqualTo("in_progress");

        // ...but a genuinely newer watch completes it again.
        push(access, Map.of("deviceId", "d", "mediaStates", List.of(state(key, "completed", 1, null, "2026-12-03T20:00:00Z"))));
        assertThat(status(access, key)).isEqualTo("completed");
        assertThat(row(access, key).get("playCount").asInt()).isEqualTo(1);
    }

    @Test
    void aPlayAfterAnUnwatchCountsWhicheverDeviceSyncsFirst() throws Exception {
        var play = Map.of("deviceId", "web",
                "watchEvents", List.of(play("new", "2026-12-02T11:00:00Z", false), play("old", "2026-12-01T20:00:00Z", false)),
                "mediaStates", List.of(state("movie:tmdb:603", "completed", 2, null, "2026-12-02T11:00:00Z")));
        var pinned = state("movie:tmdb:603", "dropped", 0, "2026-12-02T10:00:00Z", "2026-12-01T20:00:00Z");
        pinned.put("status", null);
        var unwatch = Map.of("deviceId", "phone", "watchEvents", List.of(play("old", "2026-12-01T20:00:00Z", true)), "mediaStates", List.of(pinned));
        for (var order : List.of(List.of(play, unwatch), List.of(unwatch, play))) {
            String access = accessToken();
            // Both devices know the old play; it is written first, so its removal is the later change.
            push(access, Map.of("deviceId", "web", "watchEvents", List.of(play("old", "2026-12-01T20:00:00Z", false))));
            for (var body : order) push(access, body);
            var row = row(access, "movie:tmdb:603");
            assertThat(row.get("status").asString()).isEqualTo("completed");
            assertThat(row.get("playCount").asInt()).isEqualTo(1);
        }
    }

    @Test
    void playsMadeOfflineOnTwoDevicesAreAllCounted() throws Exception {
        String access = accessToken();
        for (var p : List.of(List.of("a", "2026-12-01T20:00:00Z"), List.of("b", "2026-12-05T20:00:00Z"))) {
            push(access, Map.of("deviceId", p.getFirst(), "watchEvents", List.of(play(p.getFirst(), p.getLast(), false)),
                    "mediaStates", List.of(state("movie:tmdb:603", "completed", 1, null, p.getLast()))));
        }
        assertThat(row(access, "movie:tmdb:603").get("playCount").asInt()).isEqualTo(2);
        // The state changed with the plays, so a device that already has the first one gets it.
        assertThat(row(access, "movie:tmdb:603").get("syncRev").asLong()).isEqualTo(2);
    }

    private static Map<String, Object> play(String id, String at, boolean deleted) {
        return Map.of("clientEventId", id, "canonicalKey", "movie:tmdb:603", "provider", "manual", "status", "completed", "progressPct", 100,
                "watchedAt", at, "deleted", deleted, "updatedAt", deleted ? "2026-12-02T10:00:00Z" : at);
    }

    @Test
    void listsSyncAndCannotBeWrittenByAnotherAccount() throws Exception {
        String access = accessToken();
        UUID listId = UUID.randomUUID();
        push(access, Map.of("deviceId", "d",
                "lists", List.of(Map.of("id", listId, "name", "Weekend", "isSmart", true,
                        "smartFilterJson", "{\"maxRuntime\":105}", "exposeInStremio", true, "updatedAt", Instant.now().toString())),
                "listItems", List.of(Map.of("listId", listId, "canonicalKey", "tmdb:movie:603", "rankOrder", 1, "updatedAt", Instant.now().toString()))));

        String intruder = accessToken();
        var hijack = push(intruder, Map.of("deviceId", "x",
                "lists", List.of(Map.of("id", listId, "name", "pwned", "updatedAt", Instant.now().toString())),
                "listItems", List.of(Map.of("listId", listId, "canonicalKey", "tmdb:movie:1", "updatedAt", Instant.now().toString()))));
        assertThat(hijack.body().get("rev").asLong()).isZero();

        var all = pullAll(access);
        var list = all.get("lists").get(0);
        assertThat(list.get("name").asString()).isEqualTo("Weekend");
        assertThat(list.get("isSmart").asBoolean()).isTrue();
        assertThat(list.get("exposeInStremio").asBoolean()).isTrue();
        assertThat(json.readTree(list.get("smartFilterJson").asString()).get("maxRuntime").asInt()).isEqualTo(105);
        assertThat(all.get("listItems").size()).isEqualTo(1);
        assertThat(all.get("listItems").get(0).get("canonicalKey").asString()).isEqualTo("tmdb:movie:603");
        assertThat(pullAll(intruder).get("lists").size()).isZero();
    }

    @Test
    void pushedMappingsResolveInBatchAndKeepTheFirstAnswer() throws Exception {
        String access = accessToken();
        push(access, Map.of("deviceId", "d", "mappings", List.of(Map.of("provider", "netflix", "providerItemId", "80057281",
                "tmdbId", 66732, "imdbId", "tt4574334", "mediaType", "series"))));
        // Another account cannot repoint an existing mapping.
        push(accessToken(), Map.of("deviceId", "d", "mappings", List.of(Map.of("provider", "netflix", "providerItemId", "80057281",
                "tmdbId", 1, "imdbId", "tt0000001"))));

        var r = call("POST", "/api/v1/catalog/resolve-batch", access, Map.of("items", List.of(
                Map.of("provider", "netflix", "providerItemId", "80057281"),
                Map.of("provider", "netflix", "providerItemId", "unknown"))));
        assertThat(r.status()).isEqualTo(200);
        var mappings = r.body().get("mappings");
        assertThat(mappings.size()).isEqualTo(1);
        assertThat(mappings.get(0).get("tmdbId").asInt()).isEqualTo(66732);
        assertThat(mappings.get(0).get("imdbId").asString()).isEqualTo("tt4574334");
    }

    @Test
    void plaintextIsRefusedAfterTheSwitchToStrictE2ee() throws Exception {
        String access = accessToken();
        String now = Instant.now().toString();
        UUID list = UUID.randomUUID();
        String salt = Base64.getEncoder().encodeToString(new byte[16]);
        assertThat(call("PUT", "/api/v1/account/privacy", access, Map.of("privacyMode", "E2EE", "e2eeSalt", salt)).status()).isEqualTo(204);

        // A device in the middle of a long push has not seen the switch yet.
        for (var rows : List.of(
                Map.of("watchEvents", List.of(event("plain", "completed", 100, "exact", now))),
                Map.of("mediaStates", List.of(state("movie:tmdb:603", "completed", 1, null, now))),
                Map.of("lists", List.of(Map.of("id", list, "name", "Weekend", "updatedAt", now))),
                Map.of("listItems", List.of(Map.of("listId", list, "canonicalKey", "movie:tmdb:603", "updatedAt", now))))) {
            var body = new HashMap<String, Object>(rows);
            body.put("deviceId", "d");
            var refused = call("POST", "/api/v1/sync/push", access, body);
            assertThat(refused.status()).as(rows.toString()).isEqualTo(409);
            assertThat(refused.body().get("error").asString()).isEqualTo("PRIVACY_MODE_CHANGED");
        }
        var stored = pullAll(access);
        assertThat(stored.get("watchEvents").size() + stored.get("mediaStates").size() + stored.get("lists").size()).isZero();

        // Sealed rows, as every client sends them in this mode, still land.
        push(access, Map.of("deviceId", "d",
                "watchEvents", List.of(Map.of("clientEventId", "blind-1", "watchedAt", now, "updatedAt", now, "encryptedPayload", "c2VhbGVk")),
                "mediaStates", List.of(Map.of("canonicalKey", "blind-2", "updatedAt", now, "encryptedPayload", "c2VhbGVk")),
                "lists", List.of(Map.of("id", list, "updatedAt", now, "description", "e2ee:c2VhbGVk"))));
        assertThat(pullAll(access).get("mediaStates").size()).isEqualTo(1);
    }

    @Test
    void simultaneousMappingPushesInAnyOrderAllSucceed() throws Exception {
        List<Map<String, ?>> mappings = new ArrayList<>();
        String run = UUID.randomUUID().toString();
        for (int i = 0; i < 400; i++) mappings.add(Map.of("provider", "netflix", "providerItemId", run + "-" + i, "tmdbId", i, "mediaType", "movie"));
        List<String> users = List.of(accessToken(), accessToken(), accessToken());
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int round = 0; round < 3; round++) {
                var pushes = users.stream().map(access -> {
                    var mine = new ArrayList<>(mappings);
                    Collections.shuffle(mine);
                    return pool.submit(() -> call("POST", "/api/v1/sync/push", access, Map.of("deviceId", "d", "mappings", mine)).status());
                }).toList();
                for (var p : pushes) assertThat(p.get()).isEqualTo(200);
            }
        }
    }

    private JsonNode row(String access, String key) throws Exception {
        for (var s : pullAll(access).get("mediaStates")) {
            if (s.get("canonicalKey").asString().equals(key)) return s;
        }
        throw new AssertionError("no state for " + key);
    }

    private String status(String access, String key) throws Exception {
        return row(access, key).get("status").asString();
    }
}
