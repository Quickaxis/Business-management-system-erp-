import { App as CapApp } from "@capacitor/app";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { beginNativeActivityInteraction } from "./overlay-stack.ts";
import { sanitizePickedContactName } from "../money/contact-matcher.ts";

export type FeaturePermissionKey =
  | "camera"
  | "microphone"
  | "contacts"
  | "notifications";
export type FeaturePermissionStatus =
  | "granted"
  | "denied"
  | "permanently_denied"
  | "prompt";

export interface PermissionSnapshot {
  camera: FeaturePermissionStatus;
  microphone: FeaturePermissionStatus;
  contacts: FeaturePermissionStatus;
  notifications: FeaturePermissionStatus;
}

export interface LocalPhoneContact {
  id: string;
  name: string;
  phone: string;
}

export interface LocalContactsResult {
  status:
    | "success"
    | "unavailable"
    | "permission_denied"
    | "permanently_denied"
    | "error";
  contacts: LocalPhoneContact[];
  message?: string;
}

interface NativePermissionsPluginInterface {
  getPermissionStatuses(): Promise<PermissionSnapshot>;
  requestFeaturePermission(options: {
    permission: FeaturePermissionKey;
  }): Promise<{ status: FeaturePermissionStatus }>;
  openAppSettings(): Promise<{ opened: boolean }>;
  pickSingleContact(): Promise<{
    status: "success" | "cancelled";
    name?: string;
    phone?: string;
  }>;
  getLocalContacts(): Promise<{
    status: "success";
    contacts: LocalPhoneContact[];
  }>;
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
      "BizFlow needs microphone access only when you tap Record Voice Note or Speak to Fill.",
  },
  contacts: {
    title: "Contacts Access",
    rationale:
      "BizFlow reads only the single contact you pick when choosing Phone Contacts for a payment.",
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
      contacts: "prompt",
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

  const endInteraction = beginNativeActivityInteraction();
  try {
    const res = await NativePermissions.requestFeaturePermission({ permission });
    return res.status;
  } finally {
    endInteraction();
  }
}

export async function openAndroidAppSettings(): Promise<boolean> {
  if (!isNativeAndroidRuntime()) return false;
  const endInteraction = beginNativeActivityInteraction();
  try {
    const res = await NativePermissions.openAppSettings();
    return Boolean(res.opened);
  } finally {
    endInteraction();
  }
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

export interface MicrophonePermissionResult {
  granted: boolean;
  status: FeaturePermissionStatus;
  needsSettings: boolean;
  canRetry: boolean;
  message: string | null;
}

/**
 * Shared microphone permission manager for Record Voice Note and Speak to Fill.
 * Never prompts on startup; always queries live native runtime state on explicit user action.
 */
export async function ensureMicrophonePermission(): Promise<MicrophonePermissionResult> {
  if (!isNativeAndroidRuntime()) {
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.permissions &&
        typeof navigator.permissions.query === "function"
      ) {
        const res = await navigator.permissions.query({
          name: "microphone" as PermissionName,
        });
        if (res.state === "denied") {
          return {
            granted: false,
            status: "denied",
            needsSettings: false,
            canRetry: true,
            message:
              "Microphone permission is blocked in your browser. Allow microphone access and try again.",
          };
        }
        if (res.state === "granted") {
          return {
            granted: true,
            status: "granted",
            needsSettings: false,
            canRetry: false,
            message: null,
          };
        }
      }
    } catch {
      // Some browsers do not support permissions.query({ name: "microphone" })
    }
    return {
      granted: true,
      status: "prompt",
      needsSettings: false,
      canRetry: true,
      message: null,
    };
  }

  const current = await NativePermissions.getPermissionStatuses();
  if (current.microphone === "granted") {
    return {
      granted: true,
      status: "granted",
      needsSettings: false,
      canRetry: false,
      message: null,
    };
  }

  const requested = await NativePermissions.requestFeaturePermission({
    permission: "microphone",
  });
  if (requested.status === "granted") {
    return {
      granted: true,
      status: "granted",
      needsSettings: false,
      canRetry: false,
      message: null,
    };
  }

  if (requested.status === "permanently_denied") {
    return {
      granted: false,
      status: "permanently_denied",
      needsSettings: true,
      canRetry: false,
      message:
        "Microphone permission is blocked in Android Settings. Open Settings to allow Microphone access.",
    };
  }

  return {
    granted: false,
    status: requested.status,
    needsSettings: false,
    canRetry: true,
    message:
      "Microphone access is needed to record voice notes and use Speak to Fill. Tap again to allow.",
  };
}

export interface SingleContactPickResult {
  status:
    | "success"
    | "cancelled"
    | "unavailable"
    | "permission_denied"
    | "permanently_denied"
    | "error";
  name?: string;
  phone?: string;
  message?: string;
}

let activeContactPickPromise: Promise<SingleContactPickResult> | null = null;

/**
 * Picks a single contact on demand without uploading or reading the full phonebook.
 * Requests READ_CONTACTS only when the user explicitly taps Paid To / Received From.
 * Single-flight guarded to prevent duplicate activity launches and duplicate callbacks.
 */
export function pickSingleAndroidContact(): Promise<SingleContactPickResult> {
  if (activeContactPickPromise) {
    return activeContactPickPromise;
  }

  const run = async (): Promise<SingleContactPickResult> => {
    if (!isNativeAndroidRuntime()) {
      const nav =
        typeof navigator !== "undefined"
          ? (navigator as Navigator & {
              contacts?: {
                select?: (
                  props: string[],
                  opts?: { multiple?: boolean },
                ) => Promise<Array<{ name?: string[]; tel?: string[] }>>;
              };
            })
          : null;
      if (nav?.contacts && typeof nav.contacts.select === "function") {
        try {
          const picked = await nav.contacts.select(["name", "tel"], {
            multiple: false,
          });
          if (!picked || picked.length === 0) {
            return { status: "cancelled" };
          }
          return {
            status: "success",
            name: sanitizePickedContactName(picked[0]?.name?.[0]),
            phone: picked[0]?.tel?.[0]?.trim() ?? "",
          };
        } catch {
          return {
            status: "cancelled",
          };
        }
      }
      return {
        status: "unavailable",
        message:
          "Phone Contacts picker is available on Android devices. Tap + Add New Person to enter a contact.",
      };
    }

    const endInteraction = beginNativeActivityInteraction();
    try {
      const statuses = await NativePermissions.getPermissionStatuses();
      if (statuses.contacts !== "granted") {
        const req = await NativePermissions.requestFeaturePermission({
          permission: "contacts",
        });
        if (req.status === "permanently_denied") {
          return {
            status: "permanently_denied",
            message:
              "Contacts permission is blocked in Android Settings. Open Settings to allow Contacts access.",
          };
        }
        if (req.status !== "granted") {
          return {
            status: "permission_denied",
            message:
              "Contacts access was not granted. Tap Retry to allow picking a contact.",
          };
        }
      }

      const res = await NativePermissions.pickSingleContact();
      if (res.status !== "success") {
        return { status: "cancelled" };
      }
      return {
        status: "success",
        name: sanitizePickedContactName(res.name),
        phone: res.phone?.trim() ?? "",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("CONTACT_PICKER_ALREADY_OPEN")) {
        return { status: "cancelled" };
      }
      if (msg.includes("CONTACTS_PERMISSION_REQUIRED")) {
        return {
          status: "permission_denied",
          message: "Contacts permission is required to pick a phone contact.",
        };
      }
      if (msg.includes("CONTACTS_PICKER_UNAVAILABLE")) {
        return {
          status: "unavailable",
          message: "No contacts app is available on this device.",
        };
      }
      return {
        status: "error",
        message: "Could not read the selected contact. Please try again.",
      };
    } finally {
      endInteraction();
    }
  };

  activeContactPickPromise = run().finally(() => {
    activeContactPickPromise = null;
  });
  return activeContactPickPromise;
}

/**
 * Reads local device contacts on demand from Android Contacts Provider.
 * Requests READ_CONTACTS only when the user opens the contact selector.
 * Never uploads the phonebook to any server.
 */
export async function getLocalAndroidContacts(): Promise<LocalContactsResult> {
  if (!isNativeAndroidRuntime()) {
    return {
      status: "unavailable",
      contacts: [],
    };
  }

  const endInteraction = beginNativeActivityInteraction();
  try {
    const statuses = await NativePermissions.getPermissionStatuses();
    if (statuses.contacts !== "granted") {
      const req = await NativePermissions.requestFeaturePermission({
        permission: "contacts",
      });
      if (req.status === "permanently_denied") {
        return {
          status: "permanently_denied",
          contacts: [],
          message:
            "Contacts permission is blocked in Android Settings. Open Settings to show your phone contacts.",
        };
      }
      if (req.status !== "granted") {
        return {
          status: "permission_denied",
          contacts: [],
          message:
            "Contacts access was not granted. Tap Retry to allow reading your phone contacts.",
        };
      }
    }

    const res = await NativePermissions.getLocalContacts();
    const contacts = Array.isArray(res?.contacts)
      ? res.contacts
          .filter((c) => c && typeof c.phone === "string" && c.phone.trim().length > 0)
          .map((c, idx) => ({
            id: typeof c.id === "string" && c.id ? c.id : `local-${idx}`,
            name: typeof c.name === "string" ? c.name.trim() : "",
            phone: c.phone.trim(),
          }))
      : [];
    return {
      status: "success",
      contacts,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("CONTACTS_PERMISSION_REQUIRED")) {
      return {
        status: "permission_denied",
        contacts: [],
        message: "Contacts permission is required to list your phone contacts.",
      };
    }
    return {
      status: "error",
      contacts: [],
      message: "Could not load phone contacts right now. You can retry or add a person manually.",
    };
  } finally {
    endInteraction();
  }
}
