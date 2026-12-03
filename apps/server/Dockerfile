FROM eclipse-temurin:25-jdk AS build
WORKDIR /src
COPY gradlew settings.gradle.kts build.gradle.kts ./
COPY gradle gradle
COPY src/main src/main
RUN ./gradlew --no-daemon -q bootJar && cp "$(ls build/libs/*.jar | grep -v -- -plain.jar)" /app.jar

FROM eclipse-temurin:25-jre
COPY --from=build /app.jar /app.jar
USER 65534
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app.jar"]
