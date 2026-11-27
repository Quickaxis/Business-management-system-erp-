"use server";

import { redirect } from "next/navigation";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import {
  getMissingSupabaseEnvVars,
  isSupabaseConfigured,
} from "@/lib/supabase/config";
import {
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  sanitizeRedirectPath,
} from "@/lib/validation/schemas";

export interface AuthActionState {
  status: "idle" | "error" | "warning" | "success";
  title?: string;
  message?: string;
  fieldErrors?: Record<string, string>;
}

function mapSignInError(error: {
  code?: string;
  message?: string;
  status?: number;
}): AuthActionState {
  const code = error.code ?? "";
  const msg = error.message ?? "";

  if (code === "email_not_confirmed" || /email not confirmed/i.test(msg)) {
    return {
      status: "warning",
      title: "Email confirmation required",
      message:
        "This account has not been confirmed yet. Open the verification link sent to your email, or confirm the user in Supabase Authentication → Users.",
    };
  }

  if (
    code === "invalid_credentials" ||
    /invalid login credentials/i.test(msg)
  ) {
    return {
      status: "error",
      message:
        "Incorrect email or password. Please check your credentials and try again.",
    };
  }

  if (code === "over_request_rate_limit" || error.status === 429) {
    return {
      status: "error",
      message: "Too many sign-in attempts. Please wait a moment and try again.",
    };
  }

  return {
    status: "error",
    message: "Unable to sign in right now. Please try again.",
  };
}

const LOCALHOST_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Resolves the trusted application origin solely from NEXT_PUBLIC_SITE_URL.
 * - Production: requires a valid absolute HTTPS URL (never reads Host/X-Forwarded-Host).
 * - Development: permits an explicitly configured localhost HTTP URL or HTTPS URL.
 * Fails closed with an explicit configuration error if missing or invalid.
 */
function getOriginUrl(): string {
  const configuredSiteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const isProduction = process.env.NODE_ENV === "production";

  if (!configuredSiteUrl) {
    throw new Error(
      isProduction
        ? "Server configuration error: NEXT_PUBLIC_SITE_URL must be set to an absolute HTTPS URL in production."
        : "Configuration error: NEXT_PUBLIC_SITE_URL must be set (e.g. http://localhost:3000) for authentication email redirects.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(configuredSiteUrl);
  } catch {
    throw new Error(
      "Configuration error: NEXT_PUBLIC_SITE_URL is not a valid absolute URL.",
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error(
      "Configuration error: NEXT_PUBLIC_SITE_URL must not include credentials.",
    );
  }

  if (isProduction) {
    if (parsed.protocol !== "https:") {
      throw new Error(
        "Server configuration error: NEXT_PUBLIC_SITE_URL must use HTTPS in production.",
      );
    }
    return parsed.origin;
  }

  if (parsed.protocol === "https:") {
    return parsed.origin;
  }

  if (
    parsed.protocol === "http:" &&
    LOCALHOST_HOSTNAMES.has(parsed.hostname.toLowerCase())
  ) {
    return parsed.origin;
  }

  throw new Error(
    "Configuration error: In development, NEXT_PUBLIC_SITE_URL must be HTTPS or an explicit localhost HTTP URL (e.g. http://localhost:3000).",
  );
}

function unconfiguredState(): AuthActionState {
  const missing = getMissingSupabaseEnvVars().join(", ");
  return {
    status: "error",
    message: `Supabase is not configured yet. Missing environment variables: ${missing}.`,
  };
}

export async function signInAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  if (!isSupabaseConfigured()) {
    return unconfiguredState();
  }

  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form");
      fieldErrors[key] = issue.message;
    }
    return {
      status: "error",
      message: "Check your email and password.",
      fieldErrors,
    };
  }

  const supabase = await createSupabaseActionClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) {
    return mapSignInError(error);
  }

  const nextPath = sanitizeRedirectPath(
    typeof formData.get("next") === "string"
      ? String(formData.get("next"))
      : "/",
  );
  redirect(nextPath);
}

export async function forgotPasswordAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  if (!isSupabaseConfigured()) {
    return unconfiguredState();
  }

  const parsed = forgotPasswordSchema.safeParse({
    email: formData.get("email"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Enter a valid email address.",
    };
  }

  let origin: string;
  try {
    origin = getOriginUrl();
  } catch (err) {
    return {
      status: "error",
      message:
        err instanceof Error
          ? err.message
          : "Authentication redirect URL is not configured.",
    };
  }
  const supabase = await createSupabaseActionClient();

  const { error } = await supabase.auth.resetPasswordForEmail(
    parsed.data.email,
    {
      redirectTo: `${origin}/auth/callback?next=/reset-password`,
    },
  );

  if (error) {
    return {
      status: "error",
      message: error.message || "Could not send password reset email.",
    };
  }

  return {
    status: "success",
    message:
      "If an account exists for that email, a password reset link has been sent.",
  };
}

export async function resetPasswordAction(
  _prevState: AuthActionState,
  formData: FormData,
): Promise<AuthActionState> {
  if (!isSupabaseConfigured()) {
    return unconfiguredState();
  }

  const parsed = resetPasswordSchema.safeParse({
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form");
      fieldErrors[key] = issue.message;
    }
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid password.",
      fieldErrors,
    };
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      status: "error",
      message:
        "Your password reset link has expired or is invalid. Request a new reset link.",
    };
  }

  const { error } = await supabase.auth.updateUser({
    password: parsed.data.password,
  });

  if (error) {
    return {
      status: "error",
      message: error.message || "Unable to update password.",
    };
  }

  redirect("/");
}

export async function signOutAction(): Promise<void> {
  if (isSupabaseConfigured()) {
    const supabase = await createSupabaseActionClient();
    await supabase.auth.signOut();
  }
  redirect("/login");
}

