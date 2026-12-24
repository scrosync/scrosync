package com.scrosync.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.MapPropertySource;
import org.springframework.scheduling.annotation.EnableScheduling;

class IntegrationSyncSchedulerTest {

    @Configuration(proxyBeanMethods = false)
    @EnableScheduling
    static class Config {}

    @Test
    void anIntervalOfZeroTurnsSyncOffWithoutStoppingTheServer() {
        var connections = mock(ConnectionService.class);
        try (var context = new AnnotationConfigApplicationContext()) {
            context.getEnvironment().getPropertySources().addFirst(new MapPropertySource("test", Map.of("scrosync.integrations.sync-interval-ms", "0")));
            context.registerBean(ConnectionService.class, () -> connections);
            context.registerBean(IntegrationSyncService.class, () -> mock(IntegrationSyncService.class));
            context.register(Config.class, IntegrationSyncScheduler.class);
            context.refresh();
            assertThat(context.isRunning()).isTrue();
            context.getBean(IntegrationSyncScheduler.class).syncDueConnections();
            verify(connections, never()).dueForSync(anyLong());
        }
    }
}
