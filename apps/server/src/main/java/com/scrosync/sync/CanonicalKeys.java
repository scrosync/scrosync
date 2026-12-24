package com.scrosync.sync;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.regex.Pattern;

/** Server twin of packages/core/src/ids.ts: movie:tmdb:603, show:tmdb:1399, show:tmdb:1399:s1:e3. Keep both in step. */
public final class CanonicalKeys {

    private static final Pattern KEY = Pattern.compile("^(movie|show):(tmdb|imdb|tvdb):([^:]+)(?::s(\\d+):e(\\d+))?$");
    private static final Pattern NUMBER = Pattern.compile("0*\\d{1,10}");
    private static final Pattern IMDB = Pattern.compile("tt\\d{1,12}");

    public record Parsed(String kind, String scheme, String id, Integer season, Integer episode) {
        public boolean isEpisode() {
            return season != null;
        }

        public String showKey() {
            return kind + ":" + scheme + ":" + id;
        }
    }

    private CanonicalKeys() {}

    /**
     * type: movie, show or episode. Episodes key on the SHOW's ids. Preference tmdb > imdb > tvdb; an IMDb id that is
     * not one counts as missing. Null when the ids make no valid key.
     */
    public static String of(String type, Integer tmdbId, String imdbId, Integer tvdbId, Integer season, Integer episode) {
        String scheme = tmdbId != null ? "tmdb:" + tmdbId : imdbId != null && IMDB.matcher(imdbId).matches() ? "imdb:" + imdbId : tvdbId != null ? "tvdb:" + tvdbId : null;
        String key = switch (type) {
            case "movie" -> "movie:" + scheme;
            case "episode" -> "show:" + scheme + ":s" + season + ":e" + episode;
            default -> "show:" + scheme;
        };
        return parse(key) == null ? null : key;
    }

    public static Parsed parse(String key) {
        var m = KEY.matcher(key == null ? "" : key);
        if (!m.matches()) return null;
        Integer season = number(m.group(4)), episode = number(m.group(5));
        if (m.group(4) != null && (season == null || episode == null)) return null;
        if (m.group(2).equals("imdb") ? !IMDB.matcher(m.group(3)).matches() : number(m.group(3)) == null) return null;
        return new Parsed(m.group(1), m.group(2), m.group(3), season, episode);
    }

    /** Digits that fit an INT column (0..2147483647), else null. */
    public static Integer number(String digits) {
        if (digits == null || !NUMBER.matcher(digits).matches()) return null;
        long n = Long.parseLong(digits);
        return n > Integer.MAX_VALUE ? null : Integer.valueOf((int) n);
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
