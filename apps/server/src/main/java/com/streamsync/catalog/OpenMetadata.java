package com.streamsync.catalog;

import static com.streamsync.catalog.TmdbClient.integer;
import static com.streamsync.catalog.TmdbClient.text;

import com.streamsync.ApiException;
import static com.streamsync.catalog.MetadataService.normalizeCredits;

import com.streamsync.catalog.MetadataService.Episode;
import com.streamsync.catalog.MetadataService.Metadata;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.locks.ReentrantLock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;

/**
 * Keyless fallback used when no TMDB token is configured. Wikidata (CC0) finds titles and carries their TMDB, IMDb and
 * TVDB ids, so canonical keys stay tmdb-based; TVmaze (CC BY-SA, credit required) supplies show episodes, runtimes and
 * posters. Gaps vs TMDB: no movie posters or genres, no episode-level id lookup, thinner coverage of regional titles.
 */
@Component
public class OpenMetadata {

    private static final String TMDB_MOVIE = "P4947", TMDB_TV = "P4983", IMDB = "P345", TVDB = "P4835";
    private static final String PUBLISHED = "P577", STARTED = "P580", DURATION = "P2047";
    private static final String MINUTE = "http://www.wikidata.org/entity/Q7727";

    private static final Logger log = LoggerFactory.getLogger(OpenMetadata.class);
    /** Longest a request may queue for a Wikidata slot (clients time out around 60 s), and longest Retry-After we honor. */
    private static final Duration MAX_QUEUE = Duration.ofSeconds(30), MAX_RETRY_AFTER = Duration.ofSeconds(10);

    private final boolean enabled;
    private final Duration gap;
    private final ReentrantLock gate = new ReentrantLock();
    private long nextSlot = System.nanoTime();
    private final RestClient wikidata;
    private final RestClient tvmaze;
    private final JsonMapper json;

    public OpenMetadata(@Value("${streamsync.open-metadata.enabled:true}") boolean enabled,
                        @Value("${streamsync.metadata.contact:}") String contact,
                        @Value("${streamsync.tmdb.token:}") String tmdbToken,
                        @Value("${streamsync.wikidata.url:https://www.wikidata.org/w/api.php}") String wikidataUrl,
                        @Value("${streamsync.tvmaze.url:https://api.tvmaze.com}") String tvmazeUrl, JsonMapper json) {
        // TVmaze's /lookup answers with a same-host redirect to the show.
        var jdk = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).followRedirects(HttpClient.Redirect.NORMAL).build();
        var factory = new JdkClientHttpRequestFactory(jdk);
        factory.setReadTimeout(Duration.ofSeconds(20));
        // Wikimedia allows 10 requests a minute without contact details in the User-Agent, 200 with them. The contact
        // is the operator's choice (STREAMSYNC_METADATA_CONTACT); without one the UA stays generic.
        String ua = contact.isBlank() ? "StreamSync/1.0 (self-hosted media tracker)" : "StreamSync/1.0 (" + contact.strip() + "; self-hosted media tracker)";
        var builder = RestClient.builder().requestFactory(factory).defaultHeader("User-Agent", ua);
        this.gap = Duration.ofMillis(contact.isBlank() ? 6_000 : 300);
        if (enabled && contact.isBlank() && tmdbToken.isBlank()) log.warn("STREAMSYNC_METADATA_CONTACT is not set: Wikidata allows 10 requests a minute, so keyless matching will be slow");
        this.enabled = enabled;
        this.wikidata = builder.clone().baseUrl(wikidataUrl).build();
        this.tvmaze = builder.clone().baseUrl(tvmazeUrl).build();
        this.json = json;
    }

    public boolean enabled() {
        return enabled;
    }

    /** TMDB-shaped results ({"results":[{id, title|name, release_date|first_air_date, media_type?}]}) for items with a TMDB id. */
    public JsonNode search(String query, String type, String language) {
        String lang = language == null ? "en" : language.split("-")[0].toLowerCase(Locale.ROOT);
        var out = json.createObjectNode();
        var results = out.putArray("results");
        List<String> ids = new ArrayList<>();
        wiki(Map.of("action", "wbsearchentities", "search", query, "language", lang, "uselang", lang, "type", "item", "limit", "20"))
                .path("search").forEach(h -> ids.add(h.path("id").asString("")));
        ids.removeIf(id -> !id.matches("Q\\d+"));
        if (ids.isEmpty()) return out;
        var entities = wiki(Map.of("action", "wbgetentities", "ids", String.join("|", ids), "props", "labels|claims",
                "languages", lang.equals("en") ? "en" : lang + "|en")).path("entities");
        for (String id : ids) {
            var e = entities.path(id);
            String label = firstNonNull(text(e.path("labels").path(lang), "value"), text(e.path("labels").path("en"), "value"));
            for (String t : type.equals("multi") ? List.of("movie", "tv") : List.of(type)) {
                Integer tmdbId = number(claimText(e, t.equals("movie") ? TMDB_MOVIE : TMDB_TV));
                if (tmdbId == null || label == null) continue;
                var r = results.addObject().put("id", tmdbId).put(t.equals("movie") ? "title" : "name", label);
                String date = t.equals("movie") ? date(e, PUBLISHED, true) : firstNonNull(date(e, STARTED, true), date(e, PUBLISHED, true));
                if (date != null) r.put(t.equals("movie") ? "release_date" : "first_air_date", date);
                if (type.equals("multi")) r.put("media_type", t);
            }
        }
        return out;
    }

    /** People (Q-ids) whose label or description match, humans only, in the Search-tab people shape. */
    public JsonNode searchPeople(String query, String language) {
        String lang = language == null ? "en" : language.split("-")[0].toLowerCase(Locale.ROOT);
        var out = json.createObjectNode();
        var results = out.putArray("results");
        List<String> ids = new ArrayList<>();
        wiki(Map.of("action", "wbsearchentities", "search", query, "language", lang, "uselang", lang, "type", "item", "limit", "20"))
                .path("search").forEach(h -> ids.add(h.path("id").asString("")));
        ids.removeIf(id -> !id.matches("Q\\d+"));
        if (ids.isEmpty()) return out;
        var entities = wiki(Map.of("action", "wbgetentities", "ids", String.join("|", ids), "props", "labels|descriptions|claims",
                "languages", languages(lang))).path("entities");
        for (String id : ids) {
            var e = entities.path(id);
            String name = field(e, "labels", lang);
            if (name == null || !claimsContain(e, "P31", "Q5")) continue; // P31 (instance of) human; unlabeled items can't be shown
            var r = results.addObject();
            r.put("id", id);
            r.put("name", name);
            r.put("known_for", field(e, "descriptions", lang));
            r.putNull("profile_path");
            r.putArray("known_for_titles");
        }
        return out;
    }

    /** Person by Wikidata Q-id: must be human, then cast (P161) and director (P57) works mapped through their TMDB ids. */
    public Optional<JsonNode> person(String qid, String language) {
        String lang = language == null ? "en" : language.split("-")[0].toLowerCase(Locale.ROOT);
        var e = wiki(Map.of("action", "wbgetentities", "ids", qid, "props", "labels|descriptions|claims", "languages", languages(lang)))
                .path("entities").path(qid);
        if (!claimsContain(e, "P31", "Q5")) return Optional.empty();
        Map<String, String> works = new LinkedHashMap<>(); // work -> role; first wins, so a cast+direct credit keeps "Cast"
        collectWorks(qid, "P161", "Cast", works);
        collectWorks(qid, "P57", "Director", works);
        var out = json.createObjectNode();
        out.put("id", qid);
        out.put("name", firstNonNull(field(e, "labels", lang), qid));
        out.putNull("profile_path");
        out.put("biography", field(e, "descriptions", lang));
        var credits = out.putArray("credits");
        var ids = List.copyOf(works.keySet());
        for (int i = 0; i < ids.size(); i += 50) { // Wikidata accepts at most 50 ids per wbgetentities call
            var chunk = ids.subList(i, Math.min(i + 50, ids.size()));
            var entities = wiki(Map.of("action", "wbgetentities", "ids", String.join("|", chunk), "props", "labels|claims",
                    "languages", languages(lang))).path("entities");
            for (String id : chunk) addWorkCredits(entities.path(id), works.get(id), lang, credits);
        }
        normalizeCredits(out);
        return Optional.of(out);
    }

    private void collectWorks(String qid, String prop, String role, Map<String, String> works) {
        wiki(Map.of("action", "query", "list", "search", "srsearch", "haswbstatement:" + prop + "=" + qid, "srlimit", "50"))
                .path("query").path("search").forEach(h -> {
                    String id = h.path("title").asString("");
                    if (id.matches("Q\\d+")) works.putIfAbsent(id, role);
                });
    }

    /** One work can be both a movie and a show on TMDB; a work with neither id is skipped. */
    private void addWorkCredits(JsonNode e, String role, String lang, ArrayNode credits) {
        String title = field(e, "labels", lang);
        if (title == null) return; // the app needs a title to show a credit
        Integer movieId = number(claimText(e, TMDB_MOVIE));
        Integer tvId = number(claimText(e, TMDB_TV));
        if (movieId != null) credits.addObject().put("id", movieId).put("media_type", "movie").put("title", title)
                .put("date", date(e, PUBLISHED, true)).putNull("poster_path").put("role", role);
        if (tvId != null) credits.addObject().put("id", tvId).put("media_type", "tv").put("title", title)
                .put("date", firstNonNull(date(e, STARTED, true), date(e, PUBLISHED, true))).putNull("poster_path").put("role", role);
    }

    private static String languages(String lang) {
        return lang.equals("en") ? "en" : lang + "|en";
    }

    /** Label or description in the requested language, falling back to English. */
    private static String field(JsonNode entity, String group, String lang) {
        return firstNonNull(text(entity.path(group).path(lang), "value"), text(entity.path(group).path("en"), "value"));
    }

    /** True when any non-deprecated claim of prop holds value; entity-valued claims carry it in value.id, not as a string. */
    private static boolean claimsContain(JsonNode entity, String prop, String value) {
        for (var s : entity.path("claims").path(prop)) {
            var v = s.path("mainsnak").path("datavalue").path("value");
            if ("deprecated".equals(text(s, "rank"))) continue;
            String id = v.isString() ? v.asString() : v.path("id").asString("");
            if (value.equals(id)) return true;
        }
        return false;
    }

    /** Metadata for a TMDB id, or empty when no Wikidata item carries it. */
    public Optional<Metadata> fetch(int tmdbId, String mediaType) {
        boolean tv = mediaType.equals("tv");
        var e = entityWith(tv ? TMDB_TV : TMDB_MOVIE, Integer.toString(tmdbId));
        if (e == null) return Optional.empty();
        String imdb = claimText(e, IMDB);
        String title = text(e.path("labels").path("en"), "value");
        var now = OffsetDateTime.now();
        if (!tv) return Optional.of(new Metadata(tmdbId, "movie", imdb, null, title, null, minutes(e), date(e, PUBLISHED, false), List.of(), List.of(), null, now));
        Integer tvdb = number(claimText(e, TVDB));
        String premiered = firstNonNull(date(e, STARTED, false), date(e, PUBLISHED, false));
        var show = tvmazeShow(imdb, tvdb);
        if (show == null) return Optional.of(new Metadata(tmdbId, "tv", imdb, tvdb, title, null, null, premiered, List.of(), List.of(), null, now));
        List<Episode> episodes = new ArrayList<>();
        show.path("_embedded").path("episodes").forEach(ep -> {
            if (integer(ep, "season") != null && integer(ep, "number") != null) episodes.add(episode(ep)); // specials have no number
        });
        var next = show.path("_embedded").path("nextepisode");
        List<String> genres = new ArrayList<>();
        show.path("genres").forEach(g -> genres.add(g.asString("")));
        return Optional.of(new Metadata(tmdbId, "tv", imdb, tvdb, firstNonNull(title, text(show, "name")), text(show.path("image"), "medium"),
                firstNonNull(integer(show, "runtime"), integer(show, "averageRuntime")), firstNonNull(text(show, "premiered"), premiered),
                genres, episodes, integer(next, "season") != null && integer(next, "number") != null ? episode(next) : null, now));
    }

    /** TMDB id of a movie or show by IMDb or TVDB id. */
    public Optional<Integer> findTitle(String externalId, String source, String mediaType) {
        String prop = switch (source) {
            case "imdb_id" -> IMDB;
            case "tvdb_id" -> TVDB;
            default -> null;
        };
        var e = prop == null ? null : entityWith(prop, externalId);
        return Optional.ofNullable(e == null ? null : number(claimText(e, mediaType.equals("tv") ? TMDB_TV : TMDB_MOVIE)));
    }

    private JsonNode entityWith(String prop, String value) {
        var hits = wiki(Map.of("action", "query", "list", "search", "srsearch", "haswbstatement:" + prop + "=" + value, "srlimit", "1"))
                .path("query").path("search");
        String q = hits.isEmpty() ? "" : hits.get(0).path("title").asString("");
        if (!q.matches("Q\\d+")) return null;
        return wiki(Map.of("action", "wbgetentities", "ids", q, "props", "labels|claims", "languages", "en")).path("entities").path(q);
    }

    private JsonNode tvmazeShow(String imdb, Integer tvdb) {
        List<Map.Entry<String, String>> lookups = new ArrayList<>();
        if (imdb != null) lookups.add(Map.entry("imdb", imdb));
        if (tvdb != null) lookups.add(Map.entry("thetvdb", tvdb.toString()));
        for (var lookup : lookups) {
            try {
                var show = tvmaze.get().uri(b -> b.path("/lookup/shows").queryParam(lookup.getKey(), "{v}").build(lookup.getValue()))
                        .retrieve().body(JsonNode.class);
                Integer id = integer(show, "id");
                if (id != null) return tvmaze.get().uri("/shows/{id}?embed[]=episodes&embed[]=nextepisode", id).retrieve().body(JsonNode.class);
            } catch (HttpClientErrorException.NotFound e) {
                // not on TVmaze under this id; try the next one
            }
        }
        return null;
    }

    /** Serial and paced under Wikimedia's per-minute budget; one retry after a short Retry-After. */
    private JsonNode wiki(Map<String, String> params) {
        if (gap.multipliedBy(gate.getQueueLength() + 1L).compareTo(MAX_QUEUE) > 0) throw busy();
        gate.lock();
        try {
            pause(Duration.ofNanos(nextSlot - System.nanoTime()));
            try {
                return wikiCall(params);
            } catch (HttpClientErrorException.TooManyRequests e) {
                Duration wait = retryAfter(e.getResponseHeaders() == null ? null : e.getResponseHeaders().getFirst("Retry-After"));
                if (wait.compareTo(MAX_RETRY_AFTER) > 0) throw busy();
                pause(wait);
                return wikiCall(params);
            } finally {
                nextSlot = System.nanoTime() + gap.toNanos();
            }
        } finally {
            gate.unlock();
        }
    }

    /** Wikimedia: honor Retry-After (seconds); without one wait at least 5 s. */
    static Duration retryAfter(String header) {
        return header != null && header.strip().matches("\\d{1,6}") ? Duration.ofSeconds(Long.parseLong(header.strip())) : Duration.ofSeconds(5);
    }

    private static ApiException busy() {
        return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "METADATA_BUSY");
    }

    private static void pause(Duration d) {
        if (d.isNegative() || d.isZero()) return;
        try {
            Thread.sleep(d);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw busy();
        }
    }

    private JsonNode wikiCall(Map<String, String> params) {
        return wikidata.get().uri(b -> {
            params.keySet().forEach(k -> b.queryParam(k, "{" + k + "}"));
            return b.queryParam("format", "json").build(params);
        }).retrieve().body(JsonNode.class);
    }

    private static Episode episode(JsonNode ep) {
        return new Episode(integer(ep, "season"), integer(ep, "number"), text(ep, "airdate"), text(ep, "name"), integer(ep, "runtime"),
                text(ep.path("image"), "medium"), plain(text(ep, "summary")));
    }

    /** TVmaze summaries are HTML paragraphs. */
    private static String plain(String html) {
        if (html == null) return null;
        String s = html.replaceAll("<[^>]+>", "").replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").strip();
        return s.isEmpty() ? null : s;
    }

    /** First non-deprecated string value of a claim. */
    private static String claimText(JsonNode entity, String prop) {
        for (var s : entity.path("claims").path(prop)) {
            var v = s.path("mainsnak").path("datavalue").path("value");
            if (!"deprecated".equals(text(s, "rank")) && v.isString()) return v.asString();
        }
        return null;
    }

    /** Earliest date of a time claim: YYYY-MM-DD at day precision, else YYYY when allowed (search years), else null. */
    private static String date(JsonNode entity, String prop, boolean yearOk) {
        String best = null;
        for (var s : entity.path("claims").path(prop)) {
            var v = s.path("mainsnak").path("datavalue").path("value");
            String time = text(v, "time");
            Integer precision = integer(v, "precision");
            if (time == null || precision == null || !time.matches("\\+\\d{4}-.*")) continue;
            String d = precision >= 11 ? time.substring(1, 11) : precision >= 9 && yearOk ? time.substring(1, 5) : null;
            if (d != null && (best == null || d.compareTo(best) < 0)) best = d;
        }
        return best;
    }

    private static Integer minutes(JsonNode entity) {
        for (var s : entity.path("claims").path(DURATION)) {
            var v = s.path("mainsnak").path("datavalue").path("value");
            if (MINUTE.equals(text(v, "unit")) && text(v, "amount") != null) return (int) Math.round(Double.parseDouble(text(v, "amount")));
        }
        return null;
    }

    private static Integer number(String s) {
        return s != null && s.matches("\\d{1,9}") ? Integer.valueOf(s) : null;
    }

    private static <T> T firstNonNull(T a, T b) {
        return a != null ? a : b;
    }
}
