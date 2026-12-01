"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, Loader2, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  createCompanyWorkspaceAction,
  type WorkspaceMutationState,
} from "@/lib/workspace/actions";

const INITIAL_STATE: WorkspaceMutationState = { status: "idle" };

export function CompanyOnboardingForm({
  userName,
  pendingInvitationsCount,
}: {
  userName: string;
  pendingInvitationsCount: number;
}) {
  const router = useRouter();
  const [state, formAction, isPending] = React.useActionState(
    createCompanyWorkspaceAction,
    INITIAL_STATE,
  );

  React.useEffect(() => {
    if (state.status === "success" && state.createdWorkspaceId) {
      router.push("/");
      router.refresh();
    }
  }, [router, state.createdWorkspaceId, state.status]);

  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-4 py-12">
      <Card className="border-slate-200 bg-white shadow-sm">
        <CardHeader className="space-y-2 border-b border-slate-100">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-100 text-violet-700">
            <Building2 className="h-5 w-5" />
          </div>
          <CardTitle className="text-xl text-slate-900">
            Set Up Your Company
          </CardTitle>
          <CardDescription className="text-sm text-slate-600">
            Welcome{userName ? `, ${userName}` : ""}. Create your own independent company workspace to start managing finances, team members, and operations.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-5">
          <form action={formAction} className="space-y-4">
            {state.status === "error" && state.message && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
              >
                {state.message}
              </div>
            )}

            <div>
              <label
                htmlFor="onboarding-company-name"
                className="mb-1.5 block text-xs font-semibold text-slate-700"
              >
                Company Name
              </label>
              <Input
                id="onboarding-company-name"
                name="name"
                required
                minLength={2}
                maxLength={120}
                placeholder="e.g., Acme Enterprises Pvt Ltd"
                className="border-slate-200 bg-white text-slate-900"
              />
              {state.fieldErrors?.name && (
                <p className="mt-1 text-xs text-rose-600">
                  {state.fieldErrors.name}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="onboarding-business-type"
                className="mb-1.5 block text-xs font-semibold text-slate-700"
              >
                Business Type
              </label>
              <Input
                id="onboarding-business-type"
                name="businessType"
                required
                maxLength={80}
                placeholder="e.g., Manufacturing, Wholesale, Retail, Services"
                className="border-slate-200 bg-white text-slate-900"
              />
              {state.fieldErrors?.businessType && (
                <p className="mt-1 text-xs text-rose-600">
                  {state.fieldErrors.businessType}
                </p>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
              You will automatically become the <strong>Owner</strong> of this company with default INR &amp; April–March fiscal year settings initialized. You can invite employees later from your workspace.
            </div>

            <Button
              type="submit"
              disabled={isPending}
              className="w-full bg-violet-600 text-white hover:bg-violet-700"
            >
              {isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Creating Company...
                </>
              ) : (
                <>
                  Create Company &amp; Continue
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </Button>
          </form>

          {pendingInvitationsCount > 0 && (
            <div className="mt-4 border-t border-slate-100 pt-3 text-center text-xs text-slate-600">
              You also have {pendingInvitationsCount} pending workspace invitation(s).{" "}
              <Link
                href="/invitations"
                className="font-semibold text-violet-700 hover:underline"
              >
                View Invitations
              </Link>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

