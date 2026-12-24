package com.scrosync.stremio;

import com.scrosync.ApiException;
import com.scrosync.auth.IntegrationTokenService;
import com.scrosync.auth.IntegrationTokenService.Scope;
import com.scrosync.catalog.MetadataService;
import com.scrosync.library.LibraryService;
import com.scrosync.library.LibraryService.Item;
import com.scrosync.library.LibraryService.UpNext;
import com.scrosync.integrations.KeyResolver;
import com.scrosync.integrations.KeyResolver.Ids;
import com.scrosync.sync.CanonicalKeys;
import com.scrosync.sync.Revisions;
import com.scrosync.sync.ScrobbleService;
import com.scrosync.sync.ScrobbleService.Action;
import com.scrosync.sync.ScrobbleService.Scrobble;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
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
 * Stremio addon at /stremio/{token}/manifest.json (token scope STREMIO_ADDON). Catalogs: Continue Watching, Up Next,
 * watchlists, and every list marked "expose in Stremio"; player (scrobble) and library (watchlist) hooks. Items use
 * IMDb ids when known so Cinemeta and stream addons work; otherwise scrosync:tmdb:{id}, served by the meta resource.
 * Disabled (no catalogs, hooks ignored) in Strict E2EE.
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
    private final ScrobbleService scrobbles;
    private final KeyResolver resolver;

    StremioAddonController(IntegrationTokenService tokens, LibraryService library, MetadataService metadata, Revisions revisions, JdbcClient db,
                           ScrobbleService scrobbles, KeyResolver resolver) {
        this.scrobbles = scrobbles;
        this.resolver = resolver;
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
            catalogs.add(entry("movie", "scrosync-continue", "ScroSync: Continue Watching"));
            catalogs.add(entry("series", "scrosync-continue", "ScroSync: Continue Watching"));
            catalogs.add(entry("series", "scrosync-upnext", "ScroSync: Up Next"));
            catalogs.add(entry("movie", "scrosync-watchlist-movies", "ScroSync: Watchlist"));
            catalogs.add(entry("series", "scrosync-watchlist-series", "ScroSync: Watchlist"));
            for (var l : exposedLists(user)) {
                catalogs.add(entry("movie", "scrosync-list-" + l.id(), "ScroSync: " + l.name()));
                catalogs.add(entry("series", "scrosync-list-" + l.id(), "ScroSync: " + l.name()));
            }
        }
        var manifest = new LinkedHashMap<String, Object>();
        manifest.put("id", "dev.scrosync.addon");
        manifest.put("version", "1.0.0");
        manifest.put("name", "ScroSync");
        manifest.put("description", "Up Next, watchlists and lists from your ScroSync server.");
        manifest.put("resources", List.of("catalog", "player", "library",
                Map.of("name", "meta", "types", List.of("movie", "series"), "idPrefixes", List.of("scrosync:"))));
        manifest.put("types", List.of("movie", "series"));
        manifest.put("idPrefixes", List.of("tt", "scrosync:"));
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
        if (id.equals("scrosync-continue")) {
            metas = page(user, library.continueWatching(user, kind), skip, type);
        } else if (id.equals("scrosync-upnext") && type.equals("series")) {
            var next = library.upNext(user, today);
            metas = page(user, next.stream().map(UpNext::showKey).toList(), skip, type);
            for (int i = 0; i < metas.size(); i++) {
                var u = next.get(skip + i);
                metas.get(i).put("description", "Next: S" + u.season() + "E" + u.episode() + (u.episodeName() == null ? "" : " · " + u.episodeName()));
            }
        } else if (id.equals("scrosync-watchlist-" + (type.equals("movie") ? "movies" : "series"))) {
            metas = page(user, library.watchlist(user, kind), skip, type);
        } else if (id.startsWith("scrosync-list-")) {
            UUID listId;
            try {
                listId = UUID.fromString(id.substring("scrosync-list-".length()));
            } catch (IllegalArgumentException e) {
                throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
            }
            var keys = library.exposedList(user, listId, kind).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND"));
            metas = page(user, keys, skip, type);
        } else {
            throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
        }
        return ok(Map.of("metas", metas));
    }

    /** Only for scrosync:tmdb:{id} ids (titles without an IMDb id); tt ids are left to Cinemeta. */
    @GetMapping("/meta/{type}/{id}.json")
    ResponseEntity<Map<String, Object>> meta(@PathVariable String token, @PathVariable String type, @PathVariable String id) {
        UUID user = user(token);
        Integer tmdbId = fallbackId(id);
        if (tmdbId == null || !(type.equals("movie") || type.equals("series"))) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND");
        String tmdbType = type.equals("movie") ? "movie" : "tv";
        var m = metadata.get(user, tmdbId, tmdbType).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND"));
        var meta = new LinkedHashMap<String, Object>();
        meta.put("id", id);
        meta.put("type", type);
        meta.put("name", m.title());
        if (m.posterPath() != null) meta.put("poster", poster(m.posterPath()));
        if (m.releaseDate() != null && m.releaseDate().length() >= 4) meta.put("releaseInfo", m.releaseDate().substring(0, 4));
        meta.put("genres", m.genres());
        if (m.runtimeMins() != null) meta.put("runtime", m.runtimeMins() + " min");
        if (tmdbType.equals("tv")) {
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

    /** Stremio's player hook: action=start|pause|stop&currentTime={ms}&duration={ms}. Same engine as every other scrobbler. */
    @GetMapping("/player/{type}/{id}/{extra}.json")
    ResponseEntity<Map<String, Object>> player(@PathVariable String token, @PathVariable String type, @PathVariable String id, @PathVariable String extra) {
        UUID user = user(token);
        var args = args(extra);
        Action action = switch (args.getOrDefault("action", "")) {
            case "start" -> Action.START;
            case "pause" -> Action.PAUSE;
            case "stop" -> Action.STOP;
            default -> throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ACTION");
        };
        String key = key(user, type, id, true).orElse(null);
        if (key == null) return ok(Map.of("status", "UNRESOLVED"));
        Double pct = null;
        try {
            double current = Double.parseDouble(args.getOrDefault("currentTime", "0"));
            double duration = Double.parseDouble(args.getOrDefault("duration", "0"));
            if (duration > 0) pct = Math.min(100, current / duration * 100);
        } catch (NumberFormatException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_PROGRESS");
        }
        var r = scrobbles.scrobble(user, Scrobble.live("stremio", key, action, pct, null));
        return ok(Map.of("status", r.status(), "canonicalKey", r.canonicalKey()));
    }

    /** Stremio library hook: action=libraryAdd|libraryRemove mirrors into the watchlist. */
    @GetMapping("/library/{type}/{id}/{extra}.json")
    ResponseEntity<Map<String, Object>> library(@PathVariable String token, @PathVariable String type, @PathVariable String id, @PathVariable String extra) {
        UUID user = user(token);
        String action = args(extra).getOrDefault("action", "");
        if (!action.equals("libraryAdd") && !action.equals("libraryRemove")) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ACTION");
        String key = key(user, type, id, false).orElse(null);
        if (key == null) return ok(Map.of("status", "UNRESOLVED"));
        var r = scrobbles.watchlist(user, key, action.equals("libraryAdd"));
        return ok(Map.of("status", r.status(), "canonicalKey", r.canonicalKey()));
    }

    /** tt0133093, tt0944947:1:2, scrosync:tmdb:603, scrosync:tmdb:1399:1:2. episodes=false keeps only the title. */
    private java.util.Optional<String> key(UUID user, String type, String id, boolean episodes) {
        String[] parts = id.split(":");
        boolean series = type.equals("series");
        Integer season = null, episode = null;
        int base = id.startsWith("scrosync:") ? 3 : 1;
        if (series && episodes && parts.length == base + 2) {
            try {
                season = Integer.valueOf(parts[base]);
                episode = Integer.valueOf(parts[base + 1]);
            } catch (NumberFormatException e) {
                return java.util.Optional.empty();
            }
        }
        String kind = !series ? "movie" : season != null ? "episode" : "show";
        if (id.startsWith("scrosync:")) {
            Integer tmdb = fallbackId(String.join(":", java.util.Arrays.copyOf(parts, Math.min(3, parts.length))));
            return java.util.Optional.ofNullable(tmdb == null ? null : CanonicalKeys.of(kind, tmdb, null, null, season, episode));
        }
        if (!parts[0].matches("tt\\d+")) return java.util.Optional.empty();
        return resolver.resolve(user, new Ids(kind, null, parts[0], null, season, episode, false, null));
    }

    private static Integer fallbackId(String id) {
        var m = java.util.regex.Pattern.compile("^scrosync:tmdb:(\\d+)$").matcher(id);
        return m.matches() ? CanonicalKeys.number(m.group(1)) : null;
    }

    private static Map<String, String> args(String extra) {
        var out = new java.util.HashMap<String, String>();
        for (String part : java.net.URLDecoder.decode(extra, java.nio.charset.StandardCharsets.UTF_8).split("&")) {
            int eq = part.indexOf('=');
            if (eq > 0) out.put(part.substring(0, eq), part.substring(eq + 1));
        }
        return out;
    }

    /** TMDB poster paths are relative; the keyless fallback (TVmaze) stores absolute URLs. */
    private static String poster(String path) {
        return path.startsWith("https://") ? path : POSTER + path;
    }

    private List<Map<String, Object>> page(UUID user, List<String> keys, int skip, String type) {
        return library.items(user, keys.stream().skip(skip).limit(PAGE).toList()).stream().map(i -> preview(i, type)).toList();
    }

    private Map<String, Object> preview(Item i, String type) {
        var m = new LinkedHashMap<String, Object>();
        m.put("id", i.imdbId() != null ? i.imdbId() : i.tmdbId() != null ? "scrosync:tmdb:" + i.tmdbId() : i.key());
        m.put("type", type);
        m.put("name", i.title() == null ? i.key() : i.title());
        if (i.posterPath() != null) m.put("poster", poster(i.posterPath()));
        if (i.releaseDate() != null && i.releaseDate().length() >= 4) m.put("releaseInfo", i.releaseDate().substring(0, 4));
        if (!i.genres().isEmpty()) m.put("genres", i.genres());
        return m;
    }

    private static Map<String, Object> entry(String type, String id, String name) {
        return Map.of("type", type, "id", id, "name", name, "extra", List.of(Map.of("name", "skip")));
    }

    /** "skip=100" or "skip=100&genre=x". */
    private static int skip(String extra) {
        try {
            return Math.max(0, Integer.parseInt(args(extra).getOrDefault("skip", "0")));
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private List<ListRow> exposedLists(UUID user) {
        return db.sql("SELECT id, name FROM custom_lists WHERE user_id = :user AND expose_in_stremio AND NOT deleted ORDER BY name")
                .param("user", user).query((rs, row) -> new ListRow(rs.getObject("id", UUID.class), rs.getString("name"))).list();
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
