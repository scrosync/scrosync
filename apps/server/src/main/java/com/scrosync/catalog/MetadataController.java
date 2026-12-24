package com.scrosync.catalog;

import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** Clients fetch metadata directly; the server only stores what each user's own clients sync. */
@RestController
@RequestMapping("/api/v1/metadata")
class MetadataController {

    private final MetadataService metadata;

    MetadataController(MetadataService metadata) {
        this.metadata = metadata;
    }

    @PostMapping("/cache")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cache(@AuthenticationPrincipal Jwt jwt, @RequestBody JsonNode body) {
        metadata.cache(UUID.fromString(jwt.getSubject()), body);
    }
}
