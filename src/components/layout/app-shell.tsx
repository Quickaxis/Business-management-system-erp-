"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { DesktopSidebar } from "@/components/layout/desktop-sidebar";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { TopBar } from "@/components/layout/top-bar";
import { useWorkspace } from "@/context/workspace-context";

const QuickCaptureDialog = dynamic(
  () =>
    import("@/components/quick-capture/quick-capture-dialog").then(
      (mod) => mod.QuickCaptureDialog,
    ),
  { ssr: false },
);

const CommandSearchDialog = dynamic(
  () =>
    import("@/components/search/command-search-dialog").then(
      (mod) => mod.CommandSearchDialog,
    ),
  { ssr: false },
);

export function AppShell({ children }: { children: React.ReactNode }) {
  const { isQuickCaptureOpen, isSearchOpen } = useWorkspace();

  return (
    <div className="flex min-h-dvh w-full bg-[var(--background)] text-[var(--foreground)]">
      <DesktopSidebar />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 pt-5 pb-24 sm:px-6 md:pb-10">
          {children}
        </main>
      </div>

      <MobileBottomNav />
      {isQuickCaptureOpen && <QuickCaptureDialog />}
      {isSearchOpen && <CommandSearchDialog />}
    </div>
  );
}

