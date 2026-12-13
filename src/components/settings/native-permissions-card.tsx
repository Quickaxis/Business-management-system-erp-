"use client";

import * as React from "react";
import { Bell, Camera, ExternalLink, Mic, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  getAndroidPermissionStatuses,
  isNativeAndroidRuntime,
  openAndroidAppSettings,
  PERMISSION_EXPLANATIONS,
  requestFeaturePermissionWithRationale,
  subscribePermissionResumeRefresh,
  type FeaturePermissionKey,
  type FeaturePermissionStatus,
  type PermissionSnapshot,
} from "@/lib/mobile/permissions";

function statusBadgeVariant(
  status: FeaturePermissionStatus,
): "positive" | "warning" | "neutral" {
  if (status === "granted") return "positive";
  if (status === "permanently_denied" || status === "denied") return "warning";
  return "neutral";
}

function statusLabel(status: FeaturePermissionStatus): string {
  if (status === "granted") return "Granted";
  if (status === "permanently_denied") return "Blocked in Settings";
  if (status === "denied") return "Denied";
  return "Ask when used";
}

export function NativePermissionsCard() {
  const [isNative, setIsNative] = React.useState(false);
  const [statuses, setStatuses] = React.useState<PermissionSnapshot>({
    camera: "prompt",
    microphone: "prompt",
    contacts: "prompt",
    notifications: "prompt",
  });
  const [rationaleModal, setRationaleModal] = React.useState<{
    key: FeaturePermissionKey;
    title: string;
    rationale: string;
    resolve: (ok: boolean) => void;
  } | null>(null);

  React.useEffect(() => {
    if (!isNativeAndroidRuntime()) return;

    let stopResume: (() => Promise<void>) | null = null;
    void (async () => {
      const initial = await getAndroidPermissionStatuses();
      setIsNative(true);
      setStatuses(initial);
      stopResume = await subscribePermissionResumeRefresh((next) => {
        setStatuses(next);
      });
    })();

    return () => {
      void stopResume?.();
    };
  }, []);

  if (!isNative) return null;

  async function handleRequest(key: FeaturePermissionKey) {
    const current = statuses[key];
    if (current === "permanently_denied") {
      await openAndroidAppSettings();
      return;
    }
    const next = await requestFeaturePermissionWithRationale(
      key,
      (info) =>
        new Promise<boolean>((resolve) => {
          setRationaleModal({ key, ...info, resolve });
        }),
    );
    setStatuses((prev) => ({ ...prev, [key]: next }));
  }

  const rows: Array<{
    key: FeaturePermissionKey;
    label: string;
    detail: string;
    icon: React.ReactNode;
  }> = [
    {
      key: "camera",
      label: "Camera (Receipt Scanning)",
      detail: PERMISSION_EXPLANATIONS.camera.rationale,
      icon: <Camera className="h-4 w-4 text-[var(--foreground)]" />,
    },
    {
      key: "microphone",
      label: "Microphone (AI Voice Lead Capture)",
      detail: PERMISSION_EXPLANATIONS.microphone.rationale,
      icon: <Mic className="h-4 w-4 text-[var(--foreground)]" />,
    },
    {
      key: "notifications",
      label: "Notifications (AI Job Alerts)",
      detail: PERMISSION_EXPLANATIONS.notifications.rationale,
      icon: <Bell className="h-4 w-4 text-[var(--foreground)]" />,
    },
  ];

  return (
    <>
      <Card>
        <CardHeader className="border-b border-[var(--border)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Shield className="h-4 w-4" />
                Android Device Permissions &amp; Storage
              </CardTitle>
              <CardDescription>
                Permissions are requested only when you use a feature. App data
                is stored in private SQLite and app-private directories.
              </CardDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void openAndroidAppSettings()}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Android Settings
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 pt-5">
          {rows.map((row) => {
            const st = statuses[row.key];
            return (
              <div
                key={row.key}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/35 p-3.5"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                    {row.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[var(--foreground)]">
                      {row.label}
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      {row.detail}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={statusBadgeVariant(st)}>
                    {statusLabel(st)}
                  </Badge>
                  {st !== "granted" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleRequest(row.key)}
                    >
                      {st === "permanently_denied" ? "Open Settings" : "Allow"}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      {rationaleModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl">
            <h3 className="text-base font-semibold text-[var(--foreground)]">
              {rationaleModal.title}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-[var(--muted-foreground)]">
              {rationaleModal.rationale}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const fn = rationaleModal.resolve;
                  setRationaleModal(null);
                  fn(false);
                }}
              >
                Not Now
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  const fn = rationaleModal.resolve;
                  setRationaleModal(null);
                  fn(true);
                }}
              >
                Continue
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
