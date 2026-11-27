import type { Metadata } from "next";
import Link from "next/link";
import { ForgotPasswordForm } from "@/components/auth/auth-forms";
import { AuthShell } from "@/components/auth/auth-shell";
import { getMissingSupabaseEnvVars } from "@/lib/supabase/config";

export const metadata: Metadata = {
  title: "Forgot Password",
};

export default function ForgotPasswordPage() {
  const missingEnvVars = getMissingSupabaseEnvVars();

  return (
    <AuthShell
      title="Reset password"
      description="Enter your email address and we will send a recovery link."
      missingEnvVars={missingEnvVars}
      footer={
        <Link
          href="/login"
          className="font-medium text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)] hover:underline"
        >
          Back to sign in
        </Link>
      }
    >
      <ForgotPasswordForm disabled={missingEnvVars.length > 0} />
    </AuthShell>
  );
}

