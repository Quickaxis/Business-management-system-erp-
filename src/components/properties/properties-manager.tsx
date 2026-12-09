"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Building2,
  FolderKanban,
  Landmark,
  Loader2,
  MapPin,
  Plus,
} from "lucide-react";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { EmptyState } from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  resolveDefaultDestinationWorkspaceId,
  WorkspaceDestinationField,
} from "@/components/workspace/workspace-destination-field";
import { useWorkspace } from "@/context/workspace-context";
import { createPropertyAction } from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { MODULE_ICON_TONES, SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  PROPERTY_AREA_UNITS,
  PROPERTY_STATUSES,
  PROPERTY_TYPES,
} from "@/lib/validation/business-constants";
import type {
  PropertyAreaUnit,
  PropertyRecord,
  PropertyStatus,
  PropertyType,
} from "@/types/workspace";

export function PropertiesManager({
  initialProperties,
  projects = [],
  schemaPending,
  errorMessage,
}: {
  initialProperties: PropertyRecord[];
  projects?: { id: string; workspaceId: string; name: string }[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const [addOpen, setAddOpen] = React.useState(false);
  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState("");
  const [projectId, setProjectId] = React.useState("");
  const [name, setName] = React.useState("");
  const [propertyType, setPropertyType] = React.useState<PropertyType>("land");
  const [status, setStatus] = React.useState<PropertyStatus>("active");
  const [location, setLocation] = React.useState("");
  const [areaValue, setAreaValue] = React.useState("");
  const [areaUnit, setAreaUnit] = React.useState<PropertyAreaUnit>("katha");
  const [ownershipStatus, setOwnershipStatus] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  const scopeSet = React.useMemo(
    () => new Set(scopedWorkspaceIds),
    [scopedWorkspaceIds],
  );
  const visibleProperties = React.useMemo(
    () => initialProperties.filter((p) => scopeSet.has(p.workspaceId)),
    [initialProperties, scopeSet],
  );
  const workspaceProjects = React.useMemo(
    () => projects.filter((pr) => pr.workspaceId === targetWorkspaceId),
    [projects, targetWorkspaceId],
  );

  function openCreate() {
    setTargetWorkspaceId(
      resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
    );
    setProjectId("");
    setName("");
    setLocation("");
    setAreaValue("");
    setOwnershipStatus("");
    setNotes("");
    setErr(null);
    setAddOpen(true);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !targetWorkspaceId) return;
    setSaving(true);
    setErr(null);
    const res = await createPropertyAction({
      workspaceId: targetWorkspaceId,
      projectId: projectId || undefined,
      name,
      propertyType,
      status,
      location: location || undefined,
      areaValue: areaValue ? Number(areaValue) : undefined,
      areaUnit: areaValue ? areaUnit : undefined,
      ownershipStatus: ownershipStatus || undefined,
      notes: notes || undefined,
    });
    setSaving(false);
    if (res.status === "error") {
      setErr(res.message ?? "Unable to create property.");
      return;
    }
    setAddOpen(false);
    invalidateModulesForDomain("project");
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
            Properties &amp; Land Parcels
          </h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Dedicated property records with Land Finance, category budgets, documents, and audit history.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/documents"
            className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]"
          >
            Documents Library
          </Link>
          <Button type="button" onClick={openCreate}>
            <Plus className="h-4 w-4" />
            New Property
          </Button>
        </div>
      </div>

      <SchemaPendingNotice
        moduleName="Properties & Land Finance"
        schemaPending={schemaPending}
        errorMessage={errorMessage}
      />

      {!schemaPending && visibleProperties.length === 0 ? (
        <EmptyState
          icon={<Landmark className="h-5 w-5" />}
          title="No properties added yet"
          description="Create your first land parcel or property record to track Land Finance, budgets, and property documents."
          actionLabel="Create First Property"
          onAction={openCreate}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {visibleProperties.map((prop) => (
            <Link key={prop.id} href={`/properties/${prop.id}`}>
              <Card className="h-full p-5 transition-colors hover:border-[var(--primary)]/50">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={cn(
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border",
                        MODULE_ICON_TONES.companies,
                      )}
                    >
                      <Landmark className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-[var(--foreground)]">
                        {prop.name}
                      </h3>
                      <p className="flex items-center gap-1 truncate text-[11px] text-[var(--muted-foreground)]">
                        <Building2 className="h-3 w-3 shrink-0" />
                        {prop.workspaceName}
                      </p>
                    </div>
                  </div>
                  <Badge variant="outline" className="capitalize shrink-0">
                    {prop.status.replace(/_/g, " ")}
                  </Badge>
                </div>

                <div className="mt-3 space-y-1.5 text-xs text-[var(--muted-foreground)]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="neutral" className="capitalize">
                      {prop.propertyType.replace(/_/g, " ")}
                    </Badge>
                    {prop.areaValue !== null && (
                      <span className="font-medium text-[var(--foreground)] tabular-nums">
                        {prop.areaValue} {prop.areaUnit ?? "units"}
                      </span>
                    )}
                  </div>
                  {prop.projectName && (
                    <p className="flex items-center gap-1 text-[11px]">
                      <FolderKanban className="h-3 w-3 text-[var(--primary)]" />
                      Project: {prop.projectName}
                    </p>
                  )}
                  {prop.location && (
                    <p className="flex items-center gap-1 text-[11px]">
                      <MapPin className="h-3 w-3" />
                      {prop.location}
                    </p>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[var(--border)] pt-3 text-xs font-medium text-[var(--primary)]">
                  <span>Open Land Finance &amp; Docs</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-lg max-h-[92dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Property / Land Parcel</DialogTitle>
            <DialogDescription>
              Associate the property with its company and optional parent project. Financial totals are derived automatically from Money In/Out.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-3 text-xs">
            <WorkspaceDestinationField
              id="add-prop-ws"
              label="Company / Workspace *"
              value={targetWorkspaceId}
              onChange={(wsId) => {
                setTargetWorkspaceId(wsId);
                setProjectId("");
              }}
            />

            {workspaceProjects.length > 0 && (
              <div>
                <label className="mb-1 block font-medium">
                  Parent Project (optional)
                </label>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">Standalone property</option>
                  {workspaceProjects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium">Property Name *</label>
                <Input
                  required
                  placeholder="e.g., Khanikar Plot A-12"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Property Type</label>
                <select
                  value={propertyType}
                  onChange={(e) =>
                    setPropertyType(e.target.value as PropertyType)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {PROPERTY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as PropertyStatus)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {PROPERTY_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Area</label>
                <Input
                  type="number"
                  step="any"
                  min="0"
                  placeholder="e.g., 2.5"
                  value={areaValue}
                  onChange={(e) => setAreaValue(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Unit</label>
                <select
                  value={areaUnit}
                  onChange={(e) =>
                    setAreaUnit(e.target.value as PropertyAreaUnit)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {PROPERTY_AREA_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium">Location</label>
                <Input
                  placeholder="Area, city..."
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Ownership Status</label>
                <Input
                  placeholder="e.g., Miyadi Patta / Freehold"
                  value={ownershipStatus}
                  onChange={(e) => setOwnershipStatus(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium">Notes</label>
              <Textarea
                rows={2}
                placeholder="Boundaries, dag/patta reference, or remarks..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            {err && (
              <p className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {err}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setAddOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Saving...
                  </>
                ) : (
                  "Create Property"
                )}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
