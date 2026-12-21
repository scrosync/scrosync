package com.scrosync;

import org.springframework.boot.SpringApplication;

/** Local dev server backed by a throwaway Postgres container: ./gradlew bootTestRun */
public class TestScroSyncApplication {

    public static void main(String[] args) {
        SpringApplication.from(ScroSyncApplication::main).with(TestcontainersConfig.class).run(args);
    }
}
