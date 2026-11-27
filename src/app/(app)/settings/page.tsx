import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { SettingsShell } from "@/components/settings/settings-shell";
import { isR2Configured } from "@/lib/r2/client";

export const metadata: Metadata = {
  title: "Settings",
};

async function SettingsContent({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const params = await searchParams;
  const initialTab =
    params.tab === "workspaces" || params.tab === "security"
      ? params.tab
      : "profile";

  return (
    <SettingsShell
      key={initialTab}
      r2Configured={isR2Configured()}
      initialTab={initialTab}
    />
  );
}

export default function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <SettingsContent searchParams={searchParams} />
    </Suspense>
  );
}
