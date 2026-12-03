package com.streamsync.sync;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.regex.Pattern;

/** Server twin of packages/core/src/ids.ts: movie:tmdb:603, show:tmdb:1399, show:tmdb:1399:s1:e3. Keep both in step. */
public final class CanonicalKeys {

    private static final Pattern KEY = Pattern.compile("^(movie|show):(tmdb|imdb|tvdb):([^:]+)(?::s(\\d+):e(\\d+))?$");

    public record Parsed(String kind, String scheme, String id, Integer season, Integer episode) {
        public boolean isEpisode() {
            return season != null;
        }

        public String showKey() {
            return kind + ":" + scheme + ":" + id;
        }
    }

    private CanonicalKeys() {}

    /** type: movie, show or episode. Episodes key on the SHOW's ids. Preference tmdb > imdb > tvdb. */
    public static String of(String type, Integer tmdbId, String imdbId, Integer tvdbId, Integer season, Integer episode) {
        String scheme = tmdbId != null ? "tmdb:" + tmdbId : imdbId != null && !imdbId.isBlank() ? "imdb:" + imdbId : tvdbId != null ? "tvdb:" + tvdbId : null;
        if (scheme == null) return null;
        return switch (type) {
            case "movie" -> "movie:" + scheme;
            case "episode" -> season == null || episode == null ? null : "show:" + scheme + ":s" + season + ":e" + episode;
            default -> "show:" + scheme;
        };
    }

    public static Parsed parse(String key) {
        var m = KEY.matcher(key == null ? "" : key);
        if (!m.matches()) return null;
        return new Parsed(m.group(1), m.group(2), m.group(3),
                m.group(4) == null ? null : Integer.valueOf(m.group(4)), m.group(5) == null ? null : Integer.valueOf(m.group(5)));
    }

    /** Same as scrobbleEventId in ids.ts: one id per (source, item, minute). */
    public static String eventId(String source, String key, Instant at) {
        return sha256(source + "|" + key + "|" + Math.floorDiv(at.toEpochMilli(), 60_000L));
    }

    static String sha256(String s) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
