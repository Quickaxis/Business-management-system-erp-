import type { Metadata } from "next";
import Link from "next/link";
import { ResetPasswordForm } from "@/components/auth/auth-forms";
import { AuthShell } from "@/components/auth/auth-shell";
import { getMissingSupabaseEnvVars } from "@/lib/supabase/config";

export const metadata: Metadata = {
  title: "Set New Password",
};

export default function ResetPasswordPage() {
  const missingEnvVars = getMissingSupabaseEnvVars();

  return (
    <AuthShell
      title="Set a new password"
      description="Choose a strong password of at least 8 characters for your account."
      missingEnvVars={missingEnvVars}
      footer={
        <Link
          href="/login"
          className="font-medium text-[var(--foreground)] hover:underline"
        >
          Back to sign in
        </Link>
      }
    >
      <ResetPasswordForm disabled={missingEnvVars.length > 0} />
    </AuthShell>
  );
}

