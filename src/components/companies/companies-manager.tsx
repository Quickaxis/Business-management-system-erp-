"use client";

import * as React from "react";
import Link from "next/link";
import {
  Building2,
  Calendar,
  Check,
  Edit3,
  ImagePlus,
  Loader2,
  Lock,
  Plus,
  User,
} from "lucide-react";
import { EmptyState } from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import {
  createCompanyWorkspaceAction,
  updateCompanyWorkspaceAction,
  type WorkspaceMutationState,
} from "@/lib/workspace/actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { MODULE_ICON_TONES } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace";

const INITIAL_MUTATION_STATE: WorkspaceMutationState = { status: "idle" };

function formatDateLabel(iso?: string): string {
  if (!iso) return "Just created";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

export function CompaniesManager() {
  const { user, workspaces, activeWorkspace, setActiveWorkspaceId } =
    useWorkspace();

  const companies = React.useMemo(
    () => workspaces.filter((w) => w.kind === "company"),
    [workspaces],
  );
  const personalWorkspace = React.useMemo(
    () => workspaces.find((w) => w.kind === "personal"),
    [workspaces],
  );

  const [editingCompany, setEditingCompany] = React.useState<Workspace | null>(
    null,
  );
  const createFormRef = React.useRef<HTMLFormElement>(null);

  const [createState, createAction, isCreating] = React.useActionState(
    async (prev: WorkspaceMutationState, formData: FormData) => {
      const result = await createCompanyWorkspaceAction(prev, formData);
      if (result.status === "success") {
        invalidateModulesForDomain("workspace");
        createFormRef.current?.reset();
        if (result.createdWorkspaceId) {
          setActiveWorkspaceId(result.createdWorkspaceId);
        }
      }
      return result;
    },
    INITIAL_MUTATION_STATE,
  );
  const [editState, editAction, isEditing] = React.useActionState(
    async (prev: WorkspaceMutationState, formData: FormData) => {
      const result = await updateCompanyWorkspaceAction(prev, formData);
      if (result.status === "success") {
        invalidateModulesForDomain("workspace");
        setEditingCompany(null);
      }
      return result;
    },
    INITIAL_MUTATION_STATE,
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.companies,
            )}
          >
            <Building2 className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Companies & Workspaces
              </h1>
              <Badge variant="yellow">
                {companies.length}{" "}
                {companies.length === 1 ? "Company" : "Companies"}
              </Badge>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Create and manage isolated company workspaces. Active scope:{" "}
              <strong className="font-medium text-[var(--foreground)]">
                {activeWorkspace.name}
              </strong>
              .
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/settings?tab=branding"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Company Branding &amp; Logos
          </Link>
        </div>
      </div>

      {/* Create Company Card */}
      <Card>
        <CardHeader className="border-b border-[var(--border)] bg-[#FAEDC5]/35 pb-3.5">
          <CardTitle className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-[#79591C]" />
            Create Company Workspace
          </CardTitle>
          <CardDescription>
            Each company gets its own isolated workspace, owner membership,
            default settings, and audit trail.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <form
            ref={createFormRef}
            action={createAction}
            className="grid grid-cols-1 gap-3.5 sm:grid-cols-12 sm:items-end"
          >
            <div className="sm:col-span-5 space-y-1.5">
              <label
                htmlFor="company-name"
                className="block text-xs font-medium text-[var(--foreground)]"
              >
                Company name
              </label>
              <Input
                id="company-name"
                name="name"
                placeholder="Enter company name"
                required
                disabled={isCreating}
              />
            </div>

            <div className="sm:col-span-5 space-y-1.5">
              <label
                htmlFor="company-type"
                className="block text-xs font-medium text-[var(--foreground)]"
              >
                Business type{" "}
                <span className="font-normal text-[var(--muted-foreground)]">(optional)</span>
              </label>
              <Input
                id="company-type"
                name="businessType"
                placeholder="Enter business type"
                disabled={isCreating}
              />
            </div>

            <div className="sm:col-span-2">
              <Button type="submit" className="w-full" disabled={isCreating}>
                {isCreating && <Loader2 className="h-4 w-4 animate-spin" />}
                Create
              </Button>
            </div>
          </form>

          {createState.status === "error" && createState.message && (
            <p className="mt-3 rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
              {createState.message}
            </p>
          )}
          {createState.status === "success" && createState.message && (
            <p className="mt-3 rounded-[12px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]">
              {createState.message}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Company Workspaces List */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-[var(--foreground)]">
          Your Company Workspaces
        </h2>

        {companies.length === 0 ? (
          <EmptyState
            icon={<Building2 className="h-5 w-5" />}
            title="No company workspaces yet"
            description="Create your first company above to track business operations separately from your Personal workspace."
          />
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {companies.map((company) => {
              const isSelected = activeWorkspace.id === company.id;

              return (
                <Card
                  key={company.id}
                  tone={isSelected ? "yellow" : "default"}
                  className={cn(
                    "transition-colors",
                    isSelected
                      ? "border-[#D8B44B]"
                      : "hover:border-[var(--border-strong)]",
                  )}
                >
                  <CardContent className="p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate text-base font-semibold text-[var(--foreground)]">
                            {company.name}
                          </h3>
                          {isSelected && (
                            <Badge variant="positive">
                              <Check className="h-3 w-3" />
                              Selected
                            </Badge>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                          {company.businessType || "General Company Workspace"}
                        </p>
                      </div>

                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setEditingCompany(company)}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-xs text-[var(--muted-foreground)]">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                          Owner: {user.fullName}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                          {formatDateLabel(company.createdAt)}
                        </span>
                      </div>

                      {!isSelected && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setActiveWorkspaceId(company.id)}
                        >
                          Switch to workspace
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Isolated Personal Workspace Card (Read-Only / Non-deletable) */}
      {personalWorkspace && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--foreground)]">
            Personal Workspace
          </h2>
          <Card tone="blue">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-[var(--net-text)]">
                    {personalWorkspace.name}
                  </span>
                  <Badge variant="info">
                    <Lock className="h-3 w-3" />
                    Automatic & Isolated
                  </Badge>
                  {activeWorkspace.id === personalWorkspace.id && (
                    <Badge variant="positive">Selected</Badge>
                  )}
                </div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Created automatically for {user.email}. Enforced as unique per
                  owner and excluded from consolidated company views.
                </p>
              </div>

              {activeWorkspace.id !== personalWorkspace.id && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setActiveWorkspaceId(personalWorkspace.id)}
                >
                  Switch to Personal
                </Button>
              )}
            </CardContent>
          </Card>
        </section>
      )}

      {/* Edit Company Modal */}
      <Dialog
        open={Boolean(editingCompany)}
        onOpenChange={(open) => {
          if (!open) setEditingCompany(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Edit Company Workspace</DialogTitle>
            <DialogDescription>
              Updates are validated server-side and recorded in audit logs.
            </DialogDescription>
          </DialogHeader>

          {editingCompany && (
            <form action={editAction} className="space-y-4 p-5 pt-4">
              <input
                type="hidden"
                name="workspaceId"
                value={editingCompany.id}
              />

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-company-name"
                  className="block text-xs font-medium text-[var(--foreground)]"
                >
                  Company name
                </label>
                <Input
                  id="edit-company-name"
                  name="name"
                  defaultValue={editingCompany.name}
                  required
                  disabled={isEditing}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="edit-company-type"
                  className="block text-xs font-medium text-[var(--foreground)]"
                >
                  Business type
                </label>
                <Input
                  id="edit-company-type"
                  name="businessType"
                  defaultValue={editingCompany.businessType ?? ""}
                  placeholder="Optional"
                  disabled={isEditing}
                />
              </div>

              {editState.status === "error" && editState.message && (
                <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                  {editState.message}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditingCompany(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isEditing}>
                  {isEditing && <Loader2 className="h-4 w-4 animate-spin" />}
                  Save Changes
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
