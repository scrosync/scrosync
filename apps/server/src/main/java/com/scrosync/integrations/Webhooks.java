package com.scrosync.integrations;

import com.scrosync.integrations.KeyResolver.Ids;
import com.scrosync.sync.ScrobbleService.Action;
import java.util.List;
import java.util.Optional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.MissingNode;

/**
 * Parses Jellyfin (webhook plugin), Plex (native multipart and Tautulli JSON) and Emby webhook payloads.
 * Keys are matched case-insensitively: templates and server versions disagree on casing.
 */
final class Webhooks {

    /** rate: a rating change (Plex media.rate) instead of a playback event; rating null clears. */
    record Hook(String source, Action action, Double progressPct, Ids ids, List<String> users, boolean rate, Integer rating) {}

    private Webhooks() {}

    static Optional<Hook> jellyfin(JsonNode n) {
        String itemType = str(ci(n, "ItemType"));
        if (!"Movie".equalsIgnoreCase(itemType) && !"Episode".equalsIgnoreCase(itemType)) return Optional.empty();
        Action action = switch (String.valueOf(str(ci(n, "NotificationType")))) {
            case "PlaybackStart" -> Action.START;
            case "PlaybackProgress" -> Action.PAUSE;
            case "PlaybackStop" -> Action.STOP;
            case "UserDataSaved" -> "TogglePlayed".equals(str(ci(n, "SaveReason")))
                    ? (bool(ci(n, "Played")) ? Action.WATCHED : Action.UNWATCHED) : null;
            default -> null;
        };
        if (action == null) return Optional.empty();
        boolean episode = "Episode".equalsIgnoreCase(itemType);
        Double pct = bool(ci(n, "PlayedToCompletion")) ? Double.valueOf(100) : ratio(num(ci(n, "PlaybackPositionTicks")), num(ci(n, "RunTimeTicks")));
        var ids = new Ids(episode ? "episode" : "movie", integer(ci(n, "Provider_tmdb")), str(ci(n, "Provider_imdb")), integer(ci(n, "Provider_tvdb")),
                integer(ci(n, "SeasonNumber")), integer(ci(n, "EpisodeNumber")), episode, episode ? str(ci(n, "SeriesName")) : str(ci(n, "Name")));
        return Optional.of(new Hook("jellyfin", action, pct, ids, users(ci(n, "UserId"), ci(n, "NotificationUsername")), false, null));
    }

    static Optional<Hook> plex(JsonNode n) {
        if ("tautulli".equalsIgnoreCase(str(ci(n, "source")))) return tautulli(n);
        var meta = ci(n, "Metadata");
        String type = str(ci(meta, "type"));
        if (!"movie".equals(type) && !"episode".equals(type)) return Optional.empty();
        String event = String.valueOf(str(ci(n, "event")));
        boolean rate = event.equals("media.rate");
        Action action = switch (event) {
            case "media.play", "media.resume" -> Action.START;
            case "media.pause" -> Action.PAUSE;
            case "media.stop" -> Action.STOP;
            case "media.scrobble" -> Action.WATCHED;
            default -> null;
        };
        if (action == null && !rate) return Optional.empty();
        Integer tmdb = null, tvdb = null;
        String imdb = null;
        for (var guid : ci(meta, "Guid")) {
            String id = String.valueOf(str(ci(guid, "id")));
            if (id.startsWith("imdb://")) imdb = id.substring(7);
            else if (id.startsWith("tmdb://")) tmdb = parseInt(id.substring(7));
            else if (id.startsWith("tvdb://")) tvdb = parseInt(id.substring(7));
        }
        boolean episode = type.equals("episode");
        var ids = new Ids(type, episode ? null : tmdb, imdb, tvdb, integer(ci(meta, "parentIndex")), integer(ci(meta, "index")), episode,
                episode ? str(ci(meta, "grandparentTitle")) : str(ci(meta, "title")));
        // Plex rates 0–10 in half-star steps of 2; 0 or a missing rating means "cleared".
        Integer rating = integer(ci(n, "rating"));
        if (rating == null) rating = integer(ci(meta, "userRating"));
        if (rating != null && rating <= 0) rating = null;
        return Optional.of(new Hook("plex", action, ratio(num(ci(meta, "viewOffset")), num(ci(meta, "duration"))), ids,
                users(ci(ci(n, "Account"), "title"), ci(ci(n, "Account"), "id")), rate, rating));
    }

    /** Tautulli "JSON data" template (see docs/integrations.md): show-level ids plus season/episode numbers. */
    static Optional<Hook> tautulli(JsonNode n) {
        String type = str(ci(n, "media_type"));
        if (!"movie".equals(type) && !"episode".equals(type)) return Optional.empty();
        Action action = switch (String.valueOf(str(ci(n, "event")))) {
            case "play", "resume" -> Action.START;
            case "pause" -> Action.PAUSE;
            case "stop" -> Action.STOP;
            case "watched" -> Action.WATCHED;
            default -> null;
        };
        if (action == null) return Optional.empty();
        var ids = new Ids(type, integer(ci(n, "tmdb_id")), str(ci(n, "imdb_id")), integer(ci(n, "tvdb_id")),
                integer(ci(n, "season")), integer(ci(n, "episode")), false, str(ci(n, "title")));
        return Optional.of(new Hook("plex", action, num(ci(n, "progress")), ids, users(ci(n, "user")), false, null));
    }

    static Optional<Hook> emby(JsonNode n) {
        var item = ci(n, "Item");
        String itemType = str(ci(item, "Type"));
        if (!"Movie".equalsIgnoreCase(itemType) && !"Episode".equalsIgnoreCase(itemType)) return Optional.empty();
        Action action = switch (String.valueOf(str(ci(n, "Event")))) {
            case "playback.start", "playback.unpause" -> Action.START;
            case "playback.pause", "playback.progress" -> Action.PAUSE;
            case "playback.stop" -> Action.STOP;
            case "item.markplayed" -> Action.WATCHED;
            case "item.markunplayed" -> Action.UNWATCHED;
            default -> null;
        };
        if (action == null) return Optional.empty();
        boolean episode = "Episode".equalsIgnoreCase(itemType);
        var playback = ci(n, "PlaybackInfo");
        Double pct = bool(ci(playback, "PlayedToCompletion")) ? Double.valueOf(100) : ratio(num(ci(playback, "PositionTicks")), num(ci(item, "RunTimeTicks")));
        var provider = ci(item, "ProviderIds");
        var ids = new Ids(episode ? "episode" : "movie", integer(ci(provider, "Tmdb")), str(ci(provider, "Imdb")), integer(ci(provider, "Tvdb")),
                integer(ci(item, "ParentIndexNumber")), integer(ci(item, "IndexNumber")), episode,
                episode ? str(ci(item, "SeriesName")) : str(ci(item, "Name")));
        return Optional.of(new Hook("emby", action, pct, ids, users(ci(ci(n, "User"), "Name"), ci(ci(n, "User"), "Id")), false, null));
    }

    static JsonNode ci(JsonNode node, String key) {
        if (node == null || !node.isObject()) return MissingNode.getInstance();
        for (var e : node.properties()) if (e.getKey().equalsIgnoreCase(key)) return e.getValue();
        return MissingNode.getInstance();
    }

    static String str(JsonNode n) {
        if (n == null || n.isMissingNode() || n.isNull()) return null;
        String s = n.asString();
        return s == null || s.isBlank() ? null : s;
    }

    static Double num(JsonNode n) {
        if (n == null || n.isMissingNode() || n.isNull()) return null;
        if (n.isNumber()) return n.asDouble();
        try {
            return Double.valueOf(n.asString().trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    static Integer integer(JsonNode n) {
        Double d = num(n);
        return d == null || !(d >= 0 && d <= Integer.MAX_VALUE) ? null : d.intValue();
    }

    private static Integer parseInt(String s) {
        try {
            return Integer.valueOf(s);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static boolean bool(JsonNode n) {
        return n != null && (n.isBoolean() ? n.asBoolean() : "true".equalsIgnoreCase(str(n)));
    }

    private static Double ratio(Double position, Double total) {
        return position == null || total == null || total <= 0 ? null : Math.min(100, position / total * 100);
    }

    private static List<String> users(JsonNode... nodes) {
        return java.util.Arrays.stream(nodes).map(Webhooks::str).filter(java.util.Objects::nonNull).toList();
    }
}
