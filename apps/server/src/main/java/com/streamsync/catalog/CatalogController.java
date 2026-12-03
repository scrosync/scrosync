package com.streamsync.catalog;

import com.streamsync.catalog.CatalogService.Key;
import com.streamsync.catalog.CatalogService.Mapping;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/catalog")
class CatalogController {

    record ResolveRequest(@NotNull @Size(max = 100) List<@Valid Key> items) {}

    private final CatalogService catalog;

    CatalogController(CatalogService catalog) {
        this.catalog = catalog;
    }

    /** Only hits are returned; the client falls through to its own TMDB lookup for the rest. */
    @PostMapping("/resolve-batch")
    Map<String, List<Mapping>> resolve(@Valid @RequestBody ResolveRequest r) {
        return Map.of("mappings", catalog.resolve(r.items()));
    }
}
