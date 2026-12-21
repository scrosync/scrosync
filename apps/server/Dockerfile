# Production image: GraalVM native executable only, on Google distroless (no JDK, no shell).
# Build needs ~6-8 GB RAM for native-image; final image is small and starts fast.
FROM ghcr.io/graalvm/native-image-community:25 AS build
ARG GRADLE_VERSION=9.9.2
WORKDIR /src
# Fetch Gradle via curl (the wrapper downloader fails in some build-container networks after redirects).
RUN curl -fsSL -o /tmp/gradle.zip "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" \
    && mkdir -p /opt \
    && cd /opt \
    && jar xf /tmp/gradle.zip \
    && chmod +x "/opt/gradle-${GRADLE_VERSION}/bin/gradle" \
    && rm /tmp/gradle.zip
ENV PATH="/opt/gradle-${GRADLE_VERSION}/bin:${PATH}"
COPY settings.gradle.kts build.gradle.kts ./
COPY src/main src/main
RUN gradle --no-daemon nativeCompile \
    && cp -L /usr/lib64/libz.so.1 /tmp/libz.so.1

FROM gcr.io/distroless/cc-debian12:nonroot
WORKDIR /app
# Native-image links zlib dynamically; distroless cc omits libz. Copy it for both amd64 and arm64.
COPY --from=build /tmp/libz.so.1 /usr/lib64/libz.so.1
ENV LD_LIBRARY_PATH=/usr/lib64
COPY --from=build /src/build/native/nativeCompile/scrosync-server /app/scrosync-server
ENV PORT=8080
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/app/scrosync-server"]
