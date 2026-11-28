import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { AuthShell } from "@/components/auth/auth-shell";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Authentication Error",
};

async function AuthErrorBody({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;
  const message =
    reason === "not_configured"
      ? "Supabase environment variables are not configured yet."
      : reason === "account_suspended"
        ? "Your account has been temporarily suspended by a Platform Administrator. Contact support to restore access."
        : reason === "verification_failed"
          ? "This email verification or reset link is invalid or has expired."
          : "Authentication callback could not be completed. Please try signing in again.";

  return (
    <div className="space-y-4 text-center">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-accent)]">
        <AlertTriangle className="h-5 w-5" />
      </div>
      <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">{message}</p>
      <Link href="/login" className={buttonVariants({ className: "w-full" })}>
        Return to Sign In
      </Link>
    </div>
  );
}

export default function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  return (
    <AuthShell
      title="Authentication issue"
      description="We could not complete your sign-in or verification request."
    >
      <Suspense fallback={<p className="text-xs text-[var(--muted-foreground)]">Loading…</p>}>
        <AuthErrorBody searchParams={searchParams} />
      </Suspense>
    </AuthShell>
  );
}

