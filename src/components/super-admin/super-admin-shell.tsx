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
    <div className="min-h-dvh flex bg-[#0E1117] text-slate-100">
      {/* Desktop Distinct Dark-Slate Control Plane Rail */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col border-r border-slate-800/90 bg-[#121721]">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-800/90 px-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-400/15 border border-amber-400/35 text-amber-300">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold tracking-wider uppercase text-amber-300">
              Platform Control
            </div>
            <div className="truncate text-[11px] text-slate-400">
              SaaS Super Admin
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
                  "flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition-colors",
                  active
                    ? "bg-amber-400/15 text-amber-200 border border-amber-400/30"
                    : "text-slate-300 hover:bg-slate-800/70 hover:text-white border border-transparent",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-800/90 p-3 space-y-2">
          <div className="rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2">
            <div className="truncate text-xs font-semibold text-slate-100">
              {identity.fullName}
            </div>
            <div className="truncate text-[11px] text-slate-400">
              {identity.email}
            </div>
          </div>

          <Link
            href="/"
            className="flex items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Workspace App</span>
          </Link>

          <form action={signOutAction} onSubmit={() => clearAllModuleCache()}>
            <button
              type="submit"
              className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-rose-300 hover:bg-rose-500/10"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </form>
        </div>
      </aside>

      {/* Main Panel */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-slate-800/90 bg-[#121721]/95 px-4 backdrop-blur lg:px-6">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Toggle platform menu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 text-slate-200 lg:hidden cursor-pointer"
            >
              {mobileNavOpen ? (
                <X className="h-4 w-4" />
              ) : (
                <Menu className="h-4 w-4" />
              )}
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-400/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              Platform Super Admin
            </span>
            <span className="hidden sm:inline text-xs text-slate-400">
              Non-financial tenant governance · Server-verified privileges
            </span>
          </div>

          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 lg:hidden"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            ERP App
          </Link>
        </header>

        {mobileNavOpen && (
          <div className="border-b border-slate-800 bg-[#121721] p-3 space-y-1 lg:hidden">
            {PLATFORM_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <Link
                  key={item.id}
                  href={`/super-admin?tab=${item.id}`}
                  onClick={() => setMobileNavOpen(false)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium",
                    active
                      ? "bg-amber-400/15 text-amber-200 border border-amber-400/30"
                      : "text-slate-300 hover:bg-slate-800",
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

