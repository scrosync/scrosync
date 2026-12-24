package com.scrosync;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Caps request bodies, which are read into memory. Bodies without an announced length are counted while they are read. */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 15)
class BodyLimitFilter extends OncePerRequestFilter {

    /** The largest body is a sync push of 100 rows; in Strict E2EE a row can be a whole list, about 350 bytes an item. */
    private static final long LIMIT = 16 << 20;
    /** These read the body before they know who is asking. */
    private static final List<String> SIGNED_OUT = List.of("/api/v1/auth/", "/api/v1/billing/webhook/", "/api/v1/scrobble/");
    private static final long SIGNED_OUT_LIMIT = 1 << 20;

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        long limit = SIGNED_OUT.stream().anyMatch(request.getServletPath()::startsWith) ? SIGNED_OUT_LIMIT : LIMIT;
        try {
            if (request.getContentLengthLong() > limit) throw tooLarge();
            chain.doFilter(new Limited(request, limit), response);
        } catch (ApiException e) {
            // Only when no controller was reached; ApiExceptionHandler answers for those.
            response.setStatus(e.status().value());
            response.setContentType("application/json");
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.getWriter().write("{\"error\":\"" + e.getMessage() + "\"}");
        }
    }

    private static ApiException tooLarge() {
        return new ApiException(HttpStatus.CONTENT_TOO_LARGE, "PAYLOAD_TOO_LARGE");
    }

    private static final class Limited extends HttpServletRequestWrapper {

        private final long limit;
        private ServletInputStream body;

        Limited(HttpServletRequest request, long limit) {
            super(request);
            this.limit = limit;
        }

        @Override
        public ServletInputStream getInputStream() throws IOException {
            if (body == null) body = new Counted(super.getInputStream(), limit);
            return body;
        }
    }

    private static final class Counted extends ServletInputStream {

        private final ServletInputStream in;
        private long left;

        Counted(ServletInputStream in, long limit) {
            this.in = in;
            this.left = limit;
        }

        @Override
        public int read() throws IOException {
            int b = in.read();
            if (b >= 0) count(1);
            return b;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            int n = in.read(buffer, offset, length);
            if (n > 0) count(n);
            return n;
        }

        private void count(int n) {
            left -= n;
            if (left < 0) throw tooLarge();
        }

        @Override
        public boolean isFinished() {
            return in.isFinished();
        }

        @Override
        public boolean isReady() {
            return in.isReady();
        }

        @Override
        public void setReadListener(ReadListener listener) {
            in.setReadListener(listener);
        }
    }
}
