import { App as CapApp } from "@capacitor/app";
import { Capacitor, registerPlugin } from "@capacitor/core";

export type FeaturePermissionKey = "camera" | "microphone" | "notifications";
export type FeaturePermissionStatus =
  | "granted"
  | "denied"
  | "permanently_denied"
  | "prompt";

export interface PermissionSnapshot {
  camera: FeaturePermissionStatus;
  microphone: FeaturePermissionStatus;
  notifications: FeaturePermissionStatus;
}

interface NativePermissionsPluginInterface {
  getPermissionStatuses(): Promise<PermissionSnapshot>;
  requestFeaturePermission(options: {
    permission: FeaturePermissionKey;
  }): Promise<{ status: FeaturePermissionStatus }>;
  openAppSettings(): Promise<{ opened: boolean }>;
}

const NativePermissions = registerPlugin<NativePermissionsPluginInterface>(
  "NativePermissions",
);

export const PERMISSION_EXPLANATIONS: Record<
  FeaturePermissionKey,
  { title: string; rationale: string }
> = {
  camera: {
    title: "Camera Access",
    rationale:
      "BizFlow needs camera access only when you capture a payment receipt or document photo.",
  },
  microphone: {
    title: "Microphone Access",
    rationale:
      "BizFlow needs microphone access only when you record a voice note for AI Lead Capture.",
  },
  notifications: {
    title: "Push Notifications",
    rationale:
      "BizFlow sends notifications when background AI receipt scanning or voice lead processing finishes.",
  },
};

export function isNativeAndroidRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Capacitor.isNativePlatform() &&
    Capacitor.getPlatform() === "android"
  );
}

export async function getAndroidPermissionStatuses(): Promise<PermissionSnapshot> {
  if (!isNativeAndroidRuntime()) {
    return {
      camera: "prompt",
      microphone: "prompt",
      notifications:
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
          ? "granted"
          : "prompt",
    };
  }
  return NativePermissions.getPermissionStatuses();
}

export async function requestFeaturePermissionWithRationale(
  permission: FeaturePermissionKey,
  confirmPrompt?: (info: { title: string; rationale: string }) => Promise<boolean> | boolean,
): Promise<FeaturePermissionStatus> {
  if (!isNativeAndroidRuntime()) {
    if (permission === "notifications" && typeof Notification !== "undefined") {
      const res = await Notification.requestPermission();
      return res === "granted" ? "granted" : "denied";
    }
    return "prompt";
  }

  const current = await NativePermissions.getPermissionStatuses();
  if (current[permission] === "granted") {
    return "granted";
  }
  if (current[permission] === "permanently_denied") {
    return "permanently_denied";
  }

  if (confirmPrompt) {
    const proceed = await confirmPrompt(PERMISSION_EXPLANATIONS[permission]);
    if (!proceed) return current[permission];
  }

  const res = await NativePermissions.requestFeaturePermission({ permission });
  return res.status;
}

export async function openAndroidAppSettings(): Promise<boolean> {
  if (!isNativeAndroidRuntime()) return false;
  const res = await NativePermissions.openAppSettings();
  return Boolean(res.opened);
}

export async function subscribePermissionResumeRefresh(
  onRefresh: (snapshot: PermissionSnapshot) => void,
): Promise<() => Promise<void>> {
  if (!isNativeAndroidRuntime()) return async () => {};
  const handle = await CapApp.addListener("appStateChange", async ({ isActive }) => {
    if (isActive) {
      const snapshot = await getAndroidPermissionStatuses();
      onRefresh(snapshot);
    }
  });
  return () => handle.remove();
}
