import * as BackgroundTask from 'expo-background-task';
import * as Device from 'expo-device';
import * as TaskManager from 'expo-task-manager';
import { createServices } from './services';

/**
 * Headless SQLite <-> server JSON delta sync only. Never mounts a WebView: SVOD extraction is foreground-only
 * (invariant 2), because iOS/Android background workers cannot host one reliably.
 */
export const SYNC_TASK = 'streamsync-delta-sync';

TaskManager.defineTask(SYNC_TASK, async () => {
  try {
    const services = await createServices();
    if (!(await services.api.refresh())) return BackgroundTask.BackgroundTaskResult.Success;
    await services.engine.sync();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundSync(): Promise<void> {
  // iOS simulators do not support background tasks and log a warning on every launch.
  if (!Device.isDevice) return;
  await BackgroundTask.registerTaskAsync(SYNC_TASK, { minimumInterval: 30 });
}
