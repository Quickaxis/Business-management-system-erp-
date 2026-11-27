"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertCircle, CheckCircle2, Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  forgotPasswordAction,
  resetPasswordAction,
  signInAction,
  type AuthActionState,
} from "@/lib/auth/actions";

const INITIAL_STATE: AuthActionState = { status: "idle" };

function StatusBanner({ state }: { state: AuthActionState }) {
  if (state.status === "idle" || !state.message) return null;

  if (state.status === "success") {
    return (
      <div
        role="status"
        className="flex items-start gap-2.5 rounded-xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3.5 py-3 text-xs leading-relaxed text-[var(--money-in-text)]"
      >
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--money-in-accent)]" />
        <span>{state.message}</span>
      </div>
    );
  }

  if (state.status === "warning") {
    return (
      <div
        role="alert"
        className="flex items-start gap-2.5 rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3.5 py-3 text-xs leading-relaxed text-[var(--pending-text)]"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pending-accent)]" />
        <div className="space-y-0.5">
          {state.title && (
            <div className="font-semibold text-[var(--pending-text)]">{state.title}</div>
          )}
          <p className="text-[var(--pending-text)]/90">{state.message}</p>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3.5 py-3 text-xs leading-relaxed text-[var(--money-out-text)]"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--money-out-accent)]" />
      <span>{state.message}</span>
    </div>
  );
}

export function LoginForm({ disabled = false }: { disabled?: boolean }) {
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") ?? "/";
  const [state, action, isPending] = React.useActionState(
    signInAction,
    INITIAL_STATE,
  );

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={nextPath} />
      <StatusBanner state={state} />

      <div className="space-y-1.5">
        <label
          htmlFor="login-email"
          className="block text-[13px] font-medium text-[var(--foreground)]"
        >
          Email
        </label>
        <Input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          placeholder="Enter your email"
          required
          disabled={disabled || isPending}
          className="h-10"
        />
        {state.fieldErrors?.email && (
          <p className="text-[11px] text-[var(--money-out-text)]">{state.fieldErrors.email}</p>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="login-password"
            className="block text-[13px] font-medium text-[var(--foreground)]"
          >
            Password
          </label>
          <Link
            href="/forgot-password"
            className="text-xs font-medium text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)] hover:underline"
          >
            Forgot password?
          </Link>
        </div>
        <Input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          placeholder="Enter your password"
          required
          disabled={disabled || isPending}
          className="h-10"
        />
        {state.fieldErrors?.password && (
          <p className="text-[11px] text-[var(--money-out-text)]">
            {state.fieldErrors.password}
          </p>
        )}
      </div>

      <Button
        type="submit"
        size="lg"
        className="mt-1 w-full"
        disabled={disabled || isPending}
      >
        {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        Sign in
      </Button>
    </form>
  );
}

export function ForgotPasswordForm({
  disabled = false,
}: {
  disabled?: boolean;
}) {
  const [state, action, isPending] = React.useActionState(
    forgotPasswordAction,
    INITIAL_STATE,
  );

  return (
    <form action={action} className="space-y-4">
      <StatusBanner state={state} />

      <div className="space-y-1.5">
        <label
          htmlFor="forgot-email"
          className="block text-[13px] font-medium text-[var(--foreground)]"
        >
          Email
        </label>
        <Input
          id="forgot-email"
          name="email"
          type="email"
          autoComplete="email"
          placeholder="Enter your email"
          required
          disabled={disabled || isPending}
          className="h-10"
        />
      </div>

      <Button
        type="submit"
        size="lg"
        className="w-full"
        disabled={disabled || isPending}
      >
        {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        Send reset link
      </Button>
    </form>
  );
}

export function ResetPasswordForm({
  disabled = false,
}: {
  disabled?: boolean;
}) {
  const [state, action, isPending] = React.useActionState(
    resetPasswordAction,
    INITIAL_STATE,
  );

  return (
    <form action={action} className="space-y-4">
      <StatusBanner state={state} />

      <div className="space-y-1.5">
        <label
          htmlFor="reset-password"
          className="block text-xs font-medium text-[var(--foreground)]"
        >
          New password
        </label>
        <Input
          id="reset-password"
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder="Minimum 8 characters"
          minLength={8}
          required
          disabled={disabled || isPending}
        />
        {state.fieldErrors?.password && (
          <p className="text-[11px] text-[var(--money-out-text)]">
            {state.fieldErrors.password}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="reset-confirm"
          className="block text-xs font-medium text-[var(--foreground)]"
        >
          Confirm new password
        </label>
        <Input
          id="reset-confirm"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          placeholder="Re-enter new password"
          minLength={8}
          required
          disabled={disabled || isPending}
        />
        {state.fieldErrors?.confirmPassword && (
          <p className="text-[11px] text-[var(--money-out-text)]">
            {state.fieldErrors.confirmPassword}
          </p>
        )}
      </div>

      <Button
        type="submit"
        className="w-full"
        disabled={disabled || isPending}
      >
        {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        Update Password
      </Button>
    </form>
  );
}

