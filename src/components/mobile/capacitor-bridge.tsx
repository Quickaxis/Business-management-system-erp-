"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { PushNotifications } from "@capacitor/push-notifications";
import { SplashScreen } from "@capacitor/splash-screen";
import { CapacitorUpdater } from "@capgo/capacitor-updater";
import { cleanupTempMobileFiles } from "@/lib/mobile/storage-manager";
import { dismissTopOverlay } from "@/lib/mobile/overlay-stack";
import {
  clearAndroidPendingWake,
  scheduleAndroidBackgroundSync,
  subscribeAndroidSyncDue,
} from "@/lib/offline/background-sync";
import { getOfflineStore } from "@/lib/offline/store";
import { createSupabaseSyncTransport } from "@/lib/offline/supabase-transport";
import { drainOutbox } from "@/lib/offline/sync-engine";
import type { OfflineWorkspaceSummary } from "@/lib/offline/types";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Workspace } from "@/types/workspace";

function isNativeAndroid(): boolean {
  return (
    typeof window !== "undefined" &&
    Capacitor.isNativePlatform() &&
    Capacitor.getPlatform() === "android"
  );
}

/**
 * Lightweight native boot bridge for all routes (including /login):
 * - Signals Capgo OTA bundle readiness
 * - Hides native SplashScreen
 * - Handles Android hardware back button safely
 * Strictly no-ops on web browsers.
 */
export function CapacitorShellBoot() {
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = React.useRef(pathname);
  React.useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  const [nativeOffline, setNativeOffline] = React.useState(false);

  React.useEffect(() => {
    if (!isNativeAndroid()) return;

    let removeBack: (() => Promise<void>) | null = null;
    let removeNet: (() => Promise<void>) | null = null;

    (async () => {
      await CapacitorUpdater.notifyAppReady().catch(() => {});
      void cleanupTempMobileFiles().catch(() => {});
      await SplashScreen.hide().catch(() => {});

      const status = await Network.getStatus().catch(() => ({
        connected: navigator.onLine,
      }));
      setNativeOffline(!status.connected);

      const netHandle = await Network.addListener(
        "networkStatusChange",
        (next) => {
          setNativeOffline(!next.connected);
          if (next.connected) {
            router.refresh();
          }
        },
      );
      removeNet = () => netHandle.remove();

      const backHandle = await CapApp.addListener(
        "backButton",
        ({ canGoBack }) => {
          const activeEl = document.activeElement;
          const isEditableFocused =
            activeEl instanceof HTMLInputElement ||
            activeEl instanceof HTMLTextAreaElement;
          const keyboardLikelyOpen =
            isEditableFocused &&
            typeof window.visualViewport?.height === "number" &&
            window.visualViewport.height < window.innerHeight - 120;
          if (keyboardLikelyOpen) {
            activeEl.blur();
            return;
          }
          if (dismissTopOverlay()) {
            return;
          }
          const openOverlay = document.querySelector(
            '[data-bizflow-overlay="true"], [role="dialog"][aria-modal="true"], [data-radix-popper-content-wrapper]',
          );
          if (openOverlay) {
            document.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
            );
            return;
          }
          const current = pathnameRef.current;
          if (current === "/" || current === "/login") {
            void CapApp.minimizeApp();
          } else if (canGoBack || window.history.length > 1) {
            router.back();
          } else {
            router.push("/");
          }
        },
      );
      removeBack = () => backHandle.remove();
    })();

    return () => {
      void removeBack?.();
      void removeNet?.();
    };
  }, [router]);

  if (!nativeOffline) return null;

  return (
    <div
      role="status"
      className="fixed right-3 bottom-20 left-3 z-50 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-950 shadow-md md:left-auto md:max-w-sm"
    >
      Offline mode — waiting for internet to sync with BizFlow Cloud.
    </div>
  );
}

/**
 * Authenticated native Android bridge mounted inside AppShell:
 * - Mirrors active user & permitted workspaces to local SQLite
 * - Registers FCM push token in Supabase Auth user_metadata & handles notification taps
 * - Listens to WorkManager syncDue & Network reconnect to drain any queued outbox
 * - Cleans up device FCM token & SQLite cache on SIGNED_OUT
 * Strictly no-ops on web browsers.
 */
export function CapacitorNativeBridge({
  userId,
  userEmail,
  activeWorkspaceId,
  workspaces,
}: {
  userId: string;
  userEmail: string;
  activeWorkspaceId: string;
  workspaces: Workspace[];
}) {
  const router = useRouter();
  const currentFcmTokenRef = React.useRef<string | null>(null);

  // Mirror authenticated session & permitted workspaces to local SQLite
  React.useEffect(() => {
    if (!isNativeAndroid()) return;
    const store = getOfflineStore();
    const mapped: OfflineWorkspaceSummary[] = workspaces
      .filter((w) => w.kind !== "consolidated")
      .map((w) => ({
        id: w.id,
        name: w.name,
        kind: w.kind,
        role: "member",
        accentHex: w.accentHex,
      }));

    void (async () => {
      try {
        await store.init();
        await store.saveSession({
          userId,
          email: userEmail,
          activeWorkspaceId,
          workspaces: mapped,
          updatedAt: new Date().toISOString(),
        });
      } catch {
        // Non-fatal: never block web ERP rendering
      }
    })();
  }, [activeWorkspaceId, userEmail, userId, workspaces]);

  // Drain any offline outbox items & wire Network, WorkManager, FCM, and sign-out cleanup
  React.useEffect(() => {
    if (!isNativeAndroid()) return;

    const store = getOfflineStore();
    const supabase = createSupabaseBrowserClient();
    let removeNet: (() => Promise<void>) | null = null;
    let removeWm: (() => Promise<void>) | null = null;
    let removeReg: (() => Promise<void>) | null = null;
    let removeAction: (() => Promise<void>) | null = null;

    const drainIfPending = async () => {
      try {
        await store.init();
        const pending = await store.listOutbox(userId, undefined, [
          "pending",
          "failed",
        ]);
        if (pending.length === 0) return;

        const net = await Network.getStatus().catch(() => ({
          connected: navigator.onLine,
        }));
        if (!net.connected) {
          await scheduleAndroidBackgroundSync(15);
          return;
        }

        const transport = createSupabaseSyncTransport(supabase);
        const res = await drainOutbox({
          store,
          transport,
          userId,
          isOnline: true,
        });
        await clearAndroidPendingWake();
        if (res.synced > 0) {
          router.refresh();
        }
        if (res.nextRetryDelaySeconds !== null) {
          await scheduleAndroidBackgroundSync(res.nextRetryDelaySeconds);
        }
      } catch {
        // Non-fatal
      }
    };

    void drainIfPending();

    const { data: authSub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        void store.clearUserCache(userId).catch(() => {});
        currentFcmTokenRef.current = null;
      }
    });

    (async () => {
      const netHandle = await Network.addListener(
        "networkStatusChange",
        (status) => {
          if (status.connected) {
            void drainIfPending();
          }
        },
      );
      removeNet = () => netHandle.remove();

      removeWm = await subscribeAndroidSyncDue(() => {
        void drainIfPending();
      });

      try {
        const perm = await PushNotifications.checkPermissions();
        if (perm.receive === "prompt") {
          await PushNotifications.requestPermissions();
        }
        const regHandle = await PushNotifications.addListener(
          "registration",
          async (token) => {
            currentFcmTokenRef.current = token.value;
            const { data: userRes } = await supabase.auth.getUser();
            const existing = Array.isArray(
              userRes.user?.user_metadata?.fcm_tokens,
            )
              ? (userRes.user.user_metadata.fcm_tokens as string[])
              : [];
            const nextTokens = Array.from(
              new Set([token.value, ...existing]),
            ).slice(0, 5);
            await supabase.auth.updateUser({
              data: { fcm_tokens: nextTokens },
            });
          },
        );
        removeReg = () => regHandle.remove();

        const actionHandle = await PushNotifications.addListener(
          "pushNotificationActionPerformed",
          (action) => {
            const type = action.notification.data?.type;
            if (type === "payment_scan_job") router.push("/money");
            else if (type === "lead_capture_job") router.push("/leads");
            router.refresh();
          },
        );
        removeAction = () => actionHandle.remove();

        await PushNotifications.register();
      } catch {
        // Non-fatal if push permissions denied or FCM unavailable
      }
    })();

    return () => {
      authSub.subscription.unsubscribe();
      void removeNet?.();
      void removeWm?.();
      void removeReg?.();
      void removeAction?.();
    };
  }, [router, userId]);

  return null;
}
