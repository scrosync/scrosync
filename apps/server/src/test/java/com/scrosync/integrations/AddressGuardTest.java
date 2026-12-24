package com.scrosync.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.InetAddress;
import java.net.URI;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class AddressGuardTest {

    @ParameterizedTest
    @ValueSource(strings = {"127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10", "169.254.169.254", "100.64.0.1", "0.0.0.0",
            "192.0.0.8", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00:ec2::254", "fc00::1", "::ffff:10.0.0.1", "::127.0.0.1",
            "64:ff9b::a00:1", "2002:7f00:1::", "2001:0:53aa:64c:0:0:0:1", "ff02::1"})
    void privateAddressesAreNotPublic(String address) throws Exception {
        assertThat(AddressGuard.isPublic(InetAddress.getByName(address))).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"1.1.1.1", "172.32.0.1", "100.128.0.1", "192.0.2.1", "198.51.100.7", "2606:4700:4700::1111", "2001:4860:4860::8888"})
    void publicAddressesArePublic(String address) throws Exception {
        assertThat(AddressGuard.isPublic(InetAddress.getByName(address))).isTrue();
    }

    @Test
    void refusesEverySpellingWhenHostedAndNothingOtherwise() {
        var hosted = new AddressGuard(true);
        for (String url : new String[] {"http://localhost:8096", "http://2130706433/", "http://[::1]:8096/x", "http://user@10.0.0.1/"}) {
            assertThatThrownBy(() -> hosted.check(URI.create(url))).as(url).hasMessage("PRIVATE_ADDRESS");
            assertThatCode(() -> new AddressGuard(false).check(URI.create(url))).doesNotThrowAnyException();
        }
        // Java sees no host here and could not connect to it either.
        for (String url : new String[] {"http://no_host/", "http://127.1/"}) {
            assertThatThrownBy(() -> hosted.check(URI.create(url))).as(url).hasMessage("INVALID_BASE_URL");
        }
        assertThatThrownBy(() -> hosted.check(URI.create("http://jellyfin.invalid/"))).hasMessage("UPSTREAM_ERROR");
        assertThatCode(() -> hosted.check(URI.create("https://1.1.1.1/"))).doesNotThrowAnyException();
    }
}
