package com.streamsync.lists;

import com.streamsync.sync.SyncService;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * GET /api/v1/export/json: the account's rows in the client's StreamSync v1 backup format. In Strict E2EE the rows are
 * ciphertext, still restorable by a client holding the passphrase. Imports run client-side (packages/resolver) so they
 * work in both privacy modes.
 */
@RestController
@RequestMapping("/api/v1/export")
class ExportController {

    private final SyncService sync;

    ExportController(SyncService sync) {
        this.sync = sync;
    }

    @GetMapping("/json")
    ResponseEntity<Map<String, Object>> json(@AuthenticationPrincipal Jwt jwt) {
        UUID user = UUID.fromString(jwt.getSubject());
        List<Object> events = new ArrayList<>(), states = new ArrayList<>(), lists = new ArrayList<>(), items = new ArrayList<>();
        long since = 0;
        for (;;) {
            var page = sync.pull(user, since, 1000);
            events.addAll(page.watchEvents());
            states.addAll(page.mediaStates());
            lists.addAll(page.lists());
            items.addAll(page.listItems());
            since = page.toRev();
            if (!page.hasMore()) break;
        }
        var body = new LinkedHashMap<String, Object>();
        body.put("format", "streamsync");
        body.put("version", 1);
        body.put("exportedAt", OffsetDateTime.now().toString());
        body.put("watchEvents", events);
        body.put("mediaStates", states);
        body.put("lists", lists);
        body.put("listItems", items);
        return ResponseEntity.ok().header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"streamsync-export.json\"").body(body);
    }
}
