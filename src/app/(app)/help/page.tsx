import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Building2, Command, IndianRupee, Keyboard, ShieldCheck, Users } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Help & Shortcuts",
};

export default function HelpPage() {
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
            Help & Shortcuts
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
            Daily navigation shortcuts and workspace operating principles.
          </p>
        </div>

        <Link
          href="/"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Overview
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="border-b border-[var(--border)] bg-[#FAEDC5]/35 pb-3">
            <CardTitle className="flex items-center gap-2">
              <Keyboard className="h-4 w-4 text-[#79591C]" />
              Keyboard Shortcuts
            </CardTitle>
            <CardDescription>Fast actions anywhere in Business OS</CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 px-3 py-2.5">
              <span className="font-medium text-[var(--foreground)]">
                Global Search (People, Money, Leads, Workspaces)
              </span>
              <kbd className="rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]">
                Ctrl / Cmd + K
              </kbd>
            </div>
            <div className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 px-3 py-2.5">
              <span className="font-medium text-[var(--foreground)]">
                Open Quick Capture (Money Out, Money In, Lead, Task, Note)
              </span>
              <kbd className="rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]">
                Shift + N
              </kbd>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b border-[var(--border)] bg-[#DCE9F4]/45 pb-3">
            <CardTitle className="flex items-center gap-2">
              <Command className="h-4 w-4 text-[var(--net-text)]" />
              Core Daily Workflow
            </CardTitle>
            <CardDescription>Connected records across your companies</CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-2.5 text-xs text-[var(--muted-foreground)]">
            <div className="flex items-start gap-2.5">
              <Building2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#79591C]" />
              <span>
                <strong className="text-[var(--foreground)]">Select Scope:</strong> Use the top switcher for All Companies (consolidated read-only), an individual Company, or isolated Personal mode.
              </span>
            </div>
            <div className="flex items-start gap-2.5">
              <Users className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6E2E4E]" />
              <span>
                <strong className="text-[var(--foreground)]">Find or Add Person:</strong> Every payment links directly to a customer, vendor, contractor, or supplier without duplicate entry.
              </span>
            </div>
            <div className="flex items-start gap-2.5">
              <IndianRupee className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--money-in-accent)]" />
              <span>
                <strong className="text-[var(--foreground)]">Record Once:</strong> Recording Money In or Money Out updates the person profile, company ledger, obligation balance, dashboard, and reports automatically.
              </span>
            </div>
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--net-text)]" />
              <span>
                <strong className="text-[var(--foreground)]">Strict Privacy:</strong> Personal transactions never appear inside company totals or All Companies consolidated views.
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
