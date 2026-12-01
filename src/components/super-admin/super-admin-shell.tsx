"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Activity,
  ArrowLeft,
  Building2,
  FileClock,
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { WorkspaceSwitcher } from "@/components/layout/workspace-switcher";
import { clearAllModuleCache } from "@/lib/cache/module-data-cache";
import { signOutAction } from "@/lib/auth/actions";
import type { PlatformAdminSessionIdentity } from "@/lib/auth/super-admin";
import { cn } from "@/lib/utils";

export type SuperAdminSectionTab =
  | "overview"
  | "workspaces"
  | "users"
  | "admins"
  | "audit"
  | "health";

const PLATFORM_NAV_ITEMS: {
  id: SuperAdminSectionTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "workspaces", label: "Workspaces", icon: Building2 },
  { id: "users", label: "Users", icon: Users },
  { id: "admins", label: "Administrators", icon: ShieldCheck },
  { id: "audit", label: "Platform Audit", icon: FileClock },
  { id: "health", label: "System Health", icon: Activity },
];

export function SuperAdminShell({
  identity,
  children,
}: {
  identity: PlatformAdminSessionIdentity;
  children: React.ReactNode;
}) {
  const searchParams = useSearchParams();
  const rawTab = searchParams.get("tab") ?? "overview";
  const activeTab: SuperAdminSectionTab = PLATFORM_NAV_ITEMS.some(
    (item) => item.id === rawTab,
  )
    ? (rawTab as SuperAdminSectionTab)
    : "overview";

  const [mobileNavOpen, setMobileNavOpen] = React.useState(false);

  return (
    <div className="min-h-dvh flex bg-[#F7F6FB] text-slate-900">
      {/* Desktop Light Lavender & White Control Plane Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col border-r border-violet-100 bg-white">
        <div className="flex h-16 items-center gap-3 border-b border-violet-100 px-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-600 text-white shadow-xs">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold tracking-wide text-slate-900">
              Platform Control
            </div>
            <div className="truncate text-[11px] font-medium text-violet-700">
              Business OS Super Admin
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Super Admin Navigation">
          {PLATFORM_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <Link
                key={item.id}
                href={`/super-admin?tab=${item.id}`}
                className={cn(
                  "flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs font-medium transition-colors border",
                  active
                    ? "bg-violet-50 text-violet-700 border-violet-200 font-semibold shadow-2xs"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900 border-transparent",
                )}
              >
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0",
                    active ? "text-violet-600" : "text-slate-400",
                  )}
                />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-violet-100 p-3 space-y-2">
          <div className="rounded-xl border border-violet-100 bg-violet-50/50 px-3 py-2">
            <div className="truncate text-xs font-semibold text-slate-900">
              {identity.fullName}
            </div>
            <div className="truncate text-[11px] text-slate-500">
              {identity.email}
            </div>
          </div>

          <Link
            href="/"
            className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-slate-500" />
            <span>Back to Workspace App</span>
          </Link>

          <form action={signOutAction} onSubmit={() => clearAllModuleCache()}>
            <button
              type="submit"
              className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-rose-600 hover:bg-rose-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </form>
        </div>
      </aside>

      {/* Main Panel */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-violet-100 bg-white/95 px-4 backdrop-blur lg:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Toggle platform menu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-700 lg:hidden cursor-pointer hover:bg-slate-50"
            >
              {mobileNavOpen ? (
                <X className="h-4 w-4" />
              ) : (
                <Menu className="h-4 w-4" />
              )}
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-0.5 text-[11px] font-semibold text-violet-700">
              <ShieldCheck className="h-3 w-3" />
              Platform Super Admin
            </span>
            <span className="hidden xl:inline text-xs text-slate-500 truncate">
              Multi-tenant governance &amp; support workspace switching
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <WorkspaceSwitcher compact />
          </div>
        </header>

        {mobileNavOpen && (
          <div className="border-b border-violet-100 bg-white p-3 space-y-1 lg:hidden">
            {PLATFORM_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <Link
                  key={item.id}
                  href={`/super-admin?tab=${item.id}`}
                  onClick={() => setMobileNavOpen(false)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium border",
                    active
                      ? "bg-violet-50 text-violet-700 border-violet-200 font-semibold"
                      : "text-slate-600 hover:bg-slate-50 border-transparent",
                  )}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        )}

        <main className="mx-auto w-full max-w-[1380px] flex-1 p-4 sm:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
