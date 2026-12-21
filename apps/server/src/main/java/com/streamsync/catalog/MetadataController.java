package com.streamsync.catalog;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** Clients fetch metadata directly; the server only stores the public metadata cache they sync. */
@RestController
@RequestMapping("/api/v1/metadata")
class MetadataController {

    private final MetadataService metadata;

    MetadataController(MetadataService metadata) {
        this.metadata = metadata;
    }

    @PostMapping("/cache")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cache(@RequestBody JsonNode body) {
        metadata.cache(body);
    }
}
