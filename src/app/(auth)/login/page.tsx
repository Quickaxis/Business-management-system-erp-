import { Suspense } from "react";
import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/auth-forms";
import { AuthShell } from "@/components/auth/auth-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { getMissingSupabaseEnvVars } from "@/lib/supabase/config";

export const metadata: Metadata = {
  title: "Sign In",
};

export default function LoginPage() {
  const missingEnvVars = getMissingSupabaseEnvVars();

  return (
    <AuthShell
      title="Business OS"
      description="Sign in to continue to your workspace."
      missingEnvVars={missingEnvVars}
    >
      <Suspense fallback={<Skeleton className="h-48 w-full" />}>
        <LoginForm disabled={missingEnvVars.length > 0} />
      </Suspense>
    </AuthShell>
  );
}

