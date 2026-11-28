import * as React from "react";
import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { SuperAdminShell } from "@/components/super-admin/super-admin-shell";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requirePlatformSuperAdminPageContext } from "@/lib/auth/super-admin";

export const metadata: Metadata = {
  title: "Platform Control · Super Admin",
};

async function SuperAdminLayoutContent({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await requirePlatformSuperAdminPageContext();

  if (!ctx.authorized) {
    return (
      <div className="min-h-dvh bg-[#0F1218] text-slate-100 flex items-center justify-center p-4">
        <Card className="max-w-lg w-full border-slate-800 bg-slate-900/95 text-slate-100">
          <CardHeader className="border-b border-slate-800">
            <div className="flex items-center gap-2.5 text-amber-400">
              <ShieldAlert className="h-5 w-5" />
              <CardTitle className="text-slate-100">
                {ctx.schemaPending
                  ? "Platform Super Admin Schema Pending"
                  : "403 · Platform Control Restricted"}
              </CardTitle>
            </div>
            <CardDescription className="text-slate-400">
              Signed in as {ctx.userEmail || "authenticated user"}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4 text-xs text-slate-300">
            <p className="leading-relaxed">{ctx.reason}</p>
            {ctx.schemaPending ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-amber-200 space-y-1.5">
                <div className="font-semibold">Bootstrap Required After Migration 016</div>
                <p>
                  Apply migration <code>20261128000016_platform_super_admin.sql</code> and bootstrap the first operator using <code>public.bootstrap_first_platform_admin(user_id, reason)</code>.
                </p>
              </div>
            ) : (
              <p className="text-slate-400">
                Tenant workspace ownership and admin roles are isolated from platform SaaS administration.
              </p>
            )}
            <div className="flex items-center gap-2 pt-1">
              <Link
                href="/"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Return to Business Workspace
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <SuperAdminShell identity={ctx.identity}>{children}</SuperAdminShell>
  );
}

export default function SuperAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-[#0F1218] p-6">
          <InlineRoutePendingState
            title="Platform Control"
            description="Verifying Platform Super Admin session..."
          />
        </div>
      }
    >
      <SuperAdminLayoutContent>{children}</SuperAdminLayoutContent>
    </Suspense>
  );
}

