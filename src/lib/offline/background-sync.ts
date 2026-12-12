import { Capacitor, registerPlugin } from "@capacitor/core";

export interface SyncScheduleStatus {
  lastWorkManagerRunAt: number;
  pendingWake: boolean;
  hasActiveWork: boolean;
}

export interface BackgroundSyncPlugin {
  scheduleOneTimeSync(options?: {
    delaySeconds?: number;
  }): Promise<{ scheduled: boolean; workName: string }>;
  schedulePeriodicSync(): Promise<{ scheduled: boolean; workName: string }>;
  cancelAllSync(): Promise<{ cancelled: boolean }>;
  getSyncScheduleStatus(): Promise<SyncScheduleStatus>;
  clearPendingWake(): Promise<void>;
  addListener(
    eventName: "syncDue",
    listenerFunc: (event: { triggeredAt: number }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

const NativeBackgroundSync =
  registerPlugin<BackgroundSyncPlugin>("BackgroundSync");

export async function scheduleAndroidBackgroundSync(
  delaySeconds = 0,
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await NativeBackgroundSync.scheduleOneTimeSync({ delaySeconds });
    await NativeBackgroundSync.schedulePeriodicSync();
  } catch {
    // Non-fatal on unsupported platforms
  }
}

export async function getAndroidBackgroundSyncStatus(): Promise<SyncScheduleStatus | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    return await NativeBackgroundSync.getSyncScheduleStatus();
  } catch {
    return null;
  }
}

export async function clearAndroidPendingWake(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await NativeBackgroundSync.clearPendingWake();
  } catch {
    // Non-fatal
  }
}

export async function subscribeAndroidSyncDue(
  onSyncDue: (triggeredAt: number) => void,
): Promise<() => Promise<void>> {
  if (!Capacitor.isNativePlatform()) {
    return async () => {};
  }
  const handle = await NativeBackgroundSync.addListener("syncDue", (ev) => {
    onSyncDue(ev.triggeredAt);
  });
  return () => handle.remove();
}

