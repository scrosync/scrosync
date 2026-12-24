package com.scrosync.auth;

import com.scrosync.ApiException;
import com.scrosync.auth.AuthService.Session;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.Duration;
import java.util.Locale;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Web clients send {@code X-Client-Type: web} and get the refresh token only as an HttpOnly cookie.
 * Native clients get it in the body and keep it in expo-secure-store.
 */
@RestController
@RequestMapping("/api/v1/auth")
class AuthController {

    static final String COOKIE = "ss_refresh";
    private static final String CLIENT_HEADER = "X-Client-Type";

    record Credentials(@NotBlank @Email @Size(max = 320) String email,
                       @NotBlank @Size(min = 8, max = 128) String password,
                       @Size(max = 128) String inviteCode) {}

    record RefreshRequest(String refreshToken) {}

    record ForgotRequest(@NotBlank @Email @Size(max = 320) String email) {}

    record ResetRequest(@NotBlank @Size(max = 128) String token, @NotBlank @Size(min = 8, max = 128) String password) {}

    private final AuthService auth;
    private final PasswordResetService resets;
    private final PasswordChanges changes;

    AuthController(AuthService auth, PasswordResetService resets, PasswordChanges changes) {
        this.auth = auth;
        this.resets = resets;
        this.changes = changes;
    }

    @PostMapping("/register")
    ResponseEntity<Session> register(@Valid @RequestBody Credentials c, @RequestHeader(value = CLIENT_HEADER, required = false) String client) {
        return respond(HttpStatus.CREATED, auth.register(normalize(c.email()), c.password(), c.inviteCode()), client);
    }

    @PostMapping("/login")
    ResponseEntity<Session> login(@Valid @RequestBody Credentials c, @RequestHeader(value = CLIENT_HEADER, required = false) String client) {
        return respond(HttpStatus.OK, auth.login(normalize(c.email()), c.password()), client);
    }

    @PostMapping("/refresh")
    ResponseEntity<Session> refresh(@RequestBody(required = false) RefreshRequest body,
                                    @CookieValue(value = COOKIE, required = false) String cookie,
                                    @RequestHeader(value = CLIENT_HEADER, required = false) String client) {
        return respond(HttpStatus.OK, auth.refresh(presented(body, cookie)), client);
    }

    @PostMapping("/logout")
    ResponseEntity<Void> logout(@RequestBody(required = false) RefreshRequest body,
                                @CookieValue(value = COOKIE, required = false) String cookie) {
        auth.logout(presented(body, cookie));
        return ResponseEntity.noContent().header(HttpHeaders.SET_COOKIE, cookie("", Duration.ZERO).toString()).build();
    }

    /** 202 whether or not the account exists, so the form does not reveal who has one. */
    @PostMapping("/password/forgot")
    ResponseEntity<Void> forgot(@Valid @RequestBody ForgotRequest r) {
        resets.request(normalize(r.email()));
        return ResponseEntity.accepted().build();
    }

    @PostMapping("/password/reset")
    ResponseEntity<Void> reset(@Valid @RequestBody ResetRequest r) {
        resets.reset(r.token(), r.password());
        changes.forget();
        return ResponseEntity.noContent().build();
    }

    private static String presented(RefreshRequest body, String cookie) {
        String token = body != null && body.refreshToken() != null ? body.refreshToken() : cookie;
        if (token == null || token.isBlank()) throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_REFRESH_TOKEN");
        return token;
    }

    private static ResponseEntity<Session> respond(HttpStatus status, Session s, String client) {
        if (!"web".equals(client)) return ResponseEntity.status(status).body(s);
        return ResponseEntity.status(status)
                .header(HttpHeaders.SET_COOKIE, cookie(s.refreshToken(), AuthService.REFRESH_TTL).toString())
                .body(new Session(s.userId(), s.accessToken(), s.expiresIn(), null));
    }

    private static ResponseCookie cookie(String value, Duration maxAge) {
        return ResponseCookie.from(COOKIE, value)
                .httpOnly(true).secure(true).sameSite("Strict")
                .path("/api/v1/auth").maxAge(maxAge)
                .build();
    }

    private static String normalize(String email) {
        return email.trim().toLowerCase(Locale.ROOT);
    }
}
