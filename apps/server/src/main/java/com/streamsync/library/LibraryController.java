package com.streamsync.library;

import com.streamsync.ApiException;
import com.streamsync.library.LibraryService.CalendarEntry;
import com.streamsync.library.LibraryService.Stats;
import com.streamsync.library.LibraryService.UpNext;
import com.streamsync.sync.Revisions;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** tz: the caller's IANA zone, which decides what "today" (aired / upcoming) means. */
@RestController
@RequestMapping("/api/v1/library")
class LibraryController {

    private final LibraryService library;
    private final Revisions revisions;

    LibraryController(LibraryService library, Revisions revisions) {
        this.library = library;
        this.revisions = revisions;
    }

    @GetMapping("/up-next")
    List<UpNext> upNext(@AuthenticationPrincipal Jwt jwt, @RequestParam(defaultValue = "UTC") String tz) {
        return library.upNext(hybridUser(jwt), today(tz));
    }

    @GetMapping("/calendar")
    List<CalendarEntry> calendar(@AuthenticationPrincipal Jwt jwt, @RequestParam(defaultValue = "UTC") String tz,
                                 @RequestParam(defaultValue = "30") int days) {
        return library.calendar(hybridUser(jwt), today(tz), Math.clamp(days, 1, 90));
    }

    @GetMapping("/stats")
    Stats stats(@AuthenticationPrincipal Jwt jwt, @RequestParam(required = false) Integer year) {
        return library.stats(hybridUser(jwt), year);
    }

    private UUID hybridUser(Jwt jwt) {
        UUID user = UUID.fromString(jwt.getSubject());
        if ("E2EE".equals(revisions.privacyMode(user))) throw new ApiException(HttpStatus.CONFLICT, "E2EE_ENABLED");
        return user;
    }

    private static LocalDate today(String tz) {
        try {
            return LocalDate.now(ZoneId.of(tz));
        } catch (RuntimeException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TIMEZONE");
        }
    }
}
