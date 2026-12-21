package com.scrosync.stremio;

import java.io.ByteArrayOutputStream;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Optional;
import java.util.zip.DataFormatException;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

/**
 * Stremio's per-series watched flags (libraryItem.state.watched): "{anchorVideoId}:{anchorLength}:{base64(zlib(bits))}",
 * bit i = byte[i/8] >> (i%8) & 1 for the i-th video of the series' video list. The anchor (last watched video when it
 * was written) realigns the bits when episodes were inserted before it since. Video ids contain colons, so the string
 * is split from the right. If the anchor is not in the current video list the alignment is unknown and decoding fails.
 * Mirrors packages/stremio-codec.
 */
public record WatchedBitField(List<String> videoIds, boolean[] bits) {

    public static Optional<WatchedBitField> decode(String serialized, List<String> videoIds) {
        if (serialized == null) return Optional.empty();
        int last = serialized.lastIndexOf(':');
        int prev = last <= 0 ? -1 : serialized.lastIndexOf(':', last - 1);
        if (prev <= 0) return Optional.empty();
        String anchor = serialized.substring(0, prev);
        int anchorLength;
        byte[] packed;
        try {
            anchorLength = Integer.parseInt(serialized.substring(prev + 1, last));
            packed = inflate(Base64.getDecoder().decode(serialized.substring(last + 1)));
        } catch (IllegalArgumentException | DataFormatException e) {
            return Optional.empty();
        }
        int anchorIndex = videoIds.indexOf(anchor);
        if (anchorIndex < 0 || videoIds.lastIndexOf(anchor) != anchorIndex) return Optional.empty();
        int offset = anchorLength - anchorIndex - 1;
        boolean[] bits = new boolean[videoIds.size()];
        for (int i = 0; i < bits.length; i++) {
            int j = i + offset;
            bits[i] = j >= 0 && j / 8 < packed.length && ((packed[j / 8] >> (j % 8)) & 1) == 1;
        }
        return Optional.of(new WatchedBitField(videoIds, bits));
    }

    public static WatchedBitField empty(List<String> videoIds) {
        return new WatchedBitField(videoIds, new boolean[videoIds.size()]);
    }

    public boolean watched(String videoId) {
        int i = videoIds.indexOf(videoId);
        return i >= 0 && bits[i];
    }

    public WatchedBitField with(String videoId) {
        int i = videoIds.indexOf(videoId);
        if (i < 0 || bits[i]) return this;
        boolean[] next = Arrays.copyOf(bits, bits.length);
        next[i] = true;
        return new WatchedBitField(videoIds, next);
    }

    public WatchedBitField without(String videoId) {
        int i = videoIds.indexOf(videoId);
        if (i < 0 || !bits[i]) return this;
        boolean[] next = Arrays.copyOf(bits, bits.length);
        next[i] = false;
        return new WatchedBitField(videoIds, next);
    }

    public String encode() {
        byte[] packed = new byte[(bits.length + 7) / 8];
        int lastWatched = 0;
        for (int i = 0; i < bits.length; i++) {
            if (bits[i]) {
                packed[i / 8] |= (byte) (1 << (i % 8));
                lastWatched = i;
            }
        }
        String anchor = videoIds.isEmpty() ? "undefined" : videoIds.get(lastWatched);
        return anchor + ":" + (lastWatched + 1) + ":" + Base64.getEncoder().encodeToString(deflate(packed));
    }

    private static byte[] inflate(byte[] zlib) throws DataFormatException {
        var inflater = new Inflater();
        inflater.setInput(zlib);
        var out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        while (!inflater.finished()) {
            int n = inflater.inflate(buf);
            if (n == 0 && (inflater.needsInput() || inflater.needsDictionary())) break;
            out.write(buf, 0, n);
            if (out.size() > 1 << 20) throw new DataFormatException("bitfield too large");
        }
        inflater.end();
        return out.toByteArray();
    }

    private static byte[] deflate(byte[] raw) {
        var deflater = new Deflater();
        deflater.setInput(raw);
        deflater.finish();
        var out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        while (!deflater.finished()) out.write(buf, 0, deflater.deflate(buf));
        deflater.end();
        return out.toByteArray();
    }
}
