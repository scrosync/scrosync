package com.streamsync;

import org.springframework.boot.SpringApplication;

/** Local dev server backed by a throwaway Postgres container: ./gradlew bootTestRun */
public class TestStreamSyncApplication {

    public static void main(String[] args) {
        SpringApplication.from(StreamSyncApplication::main).with(TestcontainersConfig.class).run(args);
    }
}
