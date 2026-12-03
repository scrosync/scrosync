package com.streamsync.stremio;

import com.streamsync.ApiException;
import com.streamsync.auth.IntegrationTokenService;
import com.streamsync.auth.IntegrationTokenService.Scope;
import com.streamsync.catalog.MetadataService;
import com.streamsync.library.LibraryService;
import com.streamsync.library.LibraryService.Item;
import com.streamsync.sync.Revisions;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Stremio addon at /stremio/{token}/manifest.json (token scope STREMIO_ADDON). Catalogs: Up Next, upcoming
 * episodes, watchlists, recently watched, and every list marked "expose in Stremio". Items use IMDb ids when known
 * so Cinemeta and stream addons work; otherwise streamsync:{movie|tv}:{tmdbId}, served by this addon's meta resource.
 * Disabled (no catalogs) in Strict E2EE.
 */
@RestController
@RequestMapping("/stremio/{token}")
class StremioAddonController {

    static final int PAGE = 100;
    private static final String POSTER = "https://image.tmdb.org/t/p/w342";
    private static final CacheControl CACHE = CacheControl.maxAge(60, TimeUnit.SECONDS).staleWhileRevalidate(300, TimeUnit.SECONDS);

    private record ListRow(UUID id, String name) {}

    private final IntegrationTokenService tokens;
    private final LibraryService library;
    private final MetadataService metadata;
    private final Revisions revisions;
    private final JdbcClient db;

    StremioAddonController(IntegrationTokenService tokens, LibraryService library, MetadataService metadata, Revisions revisions, JdbcClient db) {
        this.tokens = tokens;
        this.library = library;
        this.metadata = metadata;
        this.revisions = revisions;
        this.db = db;
    }

    @GetMapping("/manifest.json")
    ResponseEntity<Map<String, Object>> manifest(@PathVariable String token) {
        UUID user = user(token);
        List<Map<String, Object>> catalogs = new ArrayList<>();
        if (!e2ee(user)) {
            catalogs.add(entry("series", "ss-upnext", "StreamSync: Up Next"));
            catalogs.add(entry("series", "ss-calendar", "StreamSync: Airing soon"));
            catalogs.add(entry("movie", "ss-watchlist", "StreamSync: Watchlist"));
            catalogs.add(entry("series", "ss-watchlist", "StreamSync: Watchlist"));
            catalogs.add(entry("movie", "ss-history", "StreamSync: Recently watched"));
            catalogs.add(entry("series", "ss-history", "StreamSync: Recently watched"));
            for (var l : exposedLists(user)) {
                catalogs.add(entry("movie", "ss-list-" + l.id(), "StreamSync: " + l.name()));
                catalogs.add(entry("series", "ss-list-" + l.id(), "StreamSync: " + l.name()));
            }
        }
        var manifest = new LinkedHashMap<String, Object>();
        manifest.put("id", "dev.streamsync.addon");
        manifest.put("version", "1.0.0");
        manifest.put("name", "StreamSync");
        manifest.put("description", "Up Next, watchlists and lists from your StreamSync server.");
        manifest.put("resources", List.of("catalog", Map.of("name", "meta", "types", List.of("movie", "series"), "idPrefixes", List.of("streamsync:"))));
        manifest.put("types", List.of("movie", "series"));
        manifest.put("idPrefixes", List.of("streamsync:"));
        manifest.put("catalogs", catalogs);
        manifest.put("behaviorHints", Map.of("configurable", false));
        return ok(manifest);
    }

    @GetMapping("/catalog/{type}/{id}.json")
    ResponseEntity<Map<String, Object>> catalog(@PathVariable String token, @PathVariable String type, @PathVariable String id) {
        return catalog(token, type, id, "");
    }

    @GetMapping("/catalog/{type}/{id}/{extra}.json")
    ResponseEntity<Map<String, Object>> catalog(@PathVariable String token, @PathVariable String type, @PathVariable String id,
                                                @PathVariable String extra) {
        UUID user = user(token);
        if (!type.equals("movie") && !type.equals("series")) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
        if (e2ee(user)) return ok(Map.of("metas", List.of()));
        int skip = skip(extra);
        String kind = type.equals("movie") ? "movie" : "show";
        LocalDate today = LocalDate.now();
        List<Map<String, Object>> metas;
        if (id.equals("ss-upnext") && type.equals("series")) {
            metas = library.upNext(user, today).stream().skip(skip).limit(PAGE).map(u -> {
                var m = preview(library.item(u.showKey()), "series");
                m.put("description", "Next: S" + u.season() + "E" + u.episode() + (u.episodeName() == null ? "" : " · " + u.episodeName()));
                return m;
            }).toList();
        } else if (id.equals("ss-calendar") && type.equals("series")) {
            var shows = new LinkedHashSet<String>();
            library.calendar(user, today, 30).stream().filter(c -> c.kind().equals("episode")).forEach(c -> shows.add(c.key().replaceAll(":s\\d+:e\\d+$", "")));
            metas = shows.stream().skip(skip).limit(PAGE).map(k -> preview(library.item(k), "series")).toList();
        } else if (id.equals("ss-watchlist")) {
            metas = library.watchlist(user, kind).stream().skip(skip).limit(PAGE).map(i -> preview(i, type)).toList();
        } else if (id.equals("ss-history")) {
            metas = library.history(user, kind, skip + PAGE).stream().skip(skip).map(i -> preview(i, type)).toList();
        } else if (id.startsWith("ss-list-")) {
            UUID listId;
            try {
                listId = UUID.fromString(id.substring("ss-list-".length()));
            } catch (IllegalArgumentException e) {
                throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
            }
            metas = library.exposedList(user, listId).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND"))
                    .stream().filter(i -> i.kind().equals(kind)).skip(skip).limit(PAGE).map(i -> preview(i, type)).toList();
        } else {
            throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
        }
        return ok(Map.of("metas", metas));
    }

    /** Only for streamsync: ids (titles without an IMDb id); tt ids are left to Cinemeta. */
    @GetMapping("/meta/{type}/{id}.json")
    ResponseEntity<Map<String, Object>> meta(@PathVariable String token, @PathVariable String type, @PathVariable String id) {
        user(token);
        var parts = id.split(":");
        if (parts.length != 3 || !parts[0].equals("streamsync") || !(parts[1].equals("movie") || parts[1].equals("tv"))) {
            throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
        }
        int tmdbId;
        try {
            tmdbId = Integer.parseInt(parts[2]);
        } catch (NumberFormatException e) {
            throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
        }
        var m = metadata.get(tmdbId, parts[1]).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND"));
        var meta = new LinkedHashMap<String, Object>();
        meta.put("id", id);
        meta.put("type", parts[1].equals("movie") ? "movie" : "series");
        meta.put("name", m.title());
        if (m.posterPath() != null) meta.put("poster", POSTER + m.posterPath());
        if (m.releaseDate() != null && m.releaseDate().length() >= 4) meta.put("releaseInfo", m.releaseDate().substring(0, 4));
        meta.put("genres", m.genres());
        if (m.runtimeMins() != null) meta.put("runtime", m.runtimeMins() + " min");
        if (parts[1].equals("tv")) {
            meta.put("videos", m.episodes().stream().map(e -> {
                var v = new LinkedHashMap<String, Object>();
                v.put("id", id + ":" + e.season() + ":" + e.episode());
                v.put("title", e.name() == null ? "Episode " + e.episode() : e.name());
                v.put("season", e.season());
                v.put("episode", e.episode());
                if (e.airDate() != null) v.put("released", e.airDate() + "T00:00:00.000Z");
                return v;
            }).toList());
        }
        return ok(Map.of("meta", meta));
    }

    private Map<String, Object> preview(Item i, String type) {
        var m = new LinkedHashMap<String, Object>();
        m.put("id", i.imdbId() != null ? i.imdbId() : i.tmdbId() != null ? "streamsync:" + (type.equals("movie") ? "movie" : "tv") + ":" + i.tmdbId() : i.key());
        m.put("type", type);
        m.put("name", i.title() == null ? i.key() : i.title());
        if (i.posterPath() != null) m.put("poster", POSTER + i.posterPath());
        if (i.releaseDate() != null && i.releaseDate().length() >= 4) m.put("releaseInfo", i.releaseDate().substring(0, 4));
        if (!i.genres().isEmpty()) m.put("genres", i.genres());
        return m;
    }

    private static Map<String, Object> entry(String type, String id, String name) {
        return Map.of("type", type, "id", id, "name", name, "extra", List.of(Map.of("name", "skip")));
    }

    /** "skip=100" or "skip=100&genre=x". */
    private static int skip(String extra) {
        for (String part : extra.split("&")) {
            if (part.startsWith("skip=")) {
                try {
                    return Math.max(0, Integer.parseInt(part.substring(5)));
                } catch (NumberFormatException e) {
                    return 0;
                }
            }
        }
        return 0;
    }

    private List<ListRow> exposedLists(UUID user) {
        return db.sql("SELECT id, name FROM custom_lists WHERE user_id = :user AND expose_in_stremio AND NOT deleted ORDER BY name")
                .param("user", user).query(ListRow.class).list();
    }

    private UUID user(String token) {
        return tokens.resolve(token, Scope.STREMIO_ADDON).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND"));
    }

    private boolean e2ee(UUID user) {
        return "E2EE".equals(revisions.privacyMode(user));
    }

    private static <T> ResponseEntity<T> ok(T body) {
        return ResponseEntity.ok().cacheControl(CACHE).body(body);
    }
}
