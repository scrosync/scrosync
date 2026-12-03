package com.streamsync;

import org.springframework.http.HttpStatus;

/** An expected API failure, rendered as {@code {"error": code}} with the given status. */
public class ApiException extends RuntimeException {

    private final HttpStatus status;

    public ApiException(HttpStatus status, String code) {
        super(code, null, false, false);
        this.status = status;
    }

    public HttpStatus status() {
        return status;
    }
}
