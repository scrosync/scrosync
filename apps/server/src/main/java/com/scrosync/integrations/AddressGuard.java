package com.scrosync.integrations;

import com.scrosync.ApiException;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Hosted only: a media server address typed by a user must not lead into the operator's own network. Runs before every
 * request, because a name can point somewhere else later; the JVM keeps the checked lookup for the connection itself.
 */
@Component
class AddressGuard {

    private final boolean blockPrivate;

    AddressGuard(@Value("${scrosync.integrations.block-private-addresses:false}") boolean blockPrivate) {
        this.blockPrivate = blockPrivate;
    }

    void check(URI uri) {
        if (!blockPrivate) return;
        if (uri.getHost() == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BASE_URL");
        try {
            for (var address : InetAddress.getAllByName(uri.getHost())) {
                if (!isPublic(address)) throw new ApiException(HttpStatus.BAD_REQUEST, "PRIVATE_ADDRESS");
            }
        } catch (UnknownHostException e) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "UPSTREAM_ERROR");
        }
    }

    static boolean isPublic(InetAddress a) {
        if (a.isAnyLocalAddress() || a.isLoopbackAddress() || a.isLinkLocalAddress() || a.isSiteLocalAddress() || a.isMulticastAddress()) return false;
        byte[] raw = a.getAddress();
        int b0 = raw[0] & 0xff, b1 = raw[1] & 0xff, b2 = raw[2] & 0xff;
        if (raw.length == 4) {
            boolean shared = b0 == 100 && b1 >= 64 && b1 < 128;
            boolean benchmark = b0 == 198 && (b1 == 18 || b1 == 19);
            boolean protocol = b0 == 192 && b1 == 0 && b2 == 0;
            return b0 != 0 && b0 < 240 && !shared && !benchmark && !protocol;
        }
        // IPv6: global unicast (2000::/3) only, without Teredo and 6to4, which can carry a private IPv4 address.
        boolean teredo = b0 == 0x20 && b1 == 0x01 && b2 == 0 && raw[3] == 0;
        boolean sixToFour = b0 == 0x20 && b1 == 0x02;
        return (b0 & 0xe0) == 0x20 && !teredo && !sixToFour;
    }
}
