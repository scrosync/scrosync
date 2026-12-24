# Production image: GraalVM native executable only, on Google distroless (no JDK, no shell).
# Build needs ~6-8 GB RAM for native-image; final image is small and starts fast.
FROM ghcr.io/graalvm/native-image-community:25@sha256:0d936f32bb8acb5bc60c41b33e05f064d7a6aaf36b726538296c54949bd4a3c0 AS build
ARG GRADLE_VERSION=9.9.4
ARG GRADLE_SHA256=b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b
WORKDIR /src
# Fetch Gradle via curl (the wrapper downloader fails in some build-container networks after redirects).
RUN curl -fsSL -o /tmp/gradle.zip "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" \
    && echo "${GRADLE_SHA256}  /tmp/gradle.zip" | sha256sum -c - \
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

FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
WORKDIR /app
# Native-image links zlib dynamically; distroless cc omits libz. Copy it for both amd64 and arm64.
COPY --from=build /tmp/libz.so.1 /usr/lib64/libz.so.1
ENV LD_LIBRARY_PATH=/usr/lib64
COPY --from=build /src/build/native/nativeCompile/scrosync-server /app/scrosync-server
ENV PORT=8080
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/app/scrosync-server"]
