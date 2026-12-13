"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  LayoutGrid,
  List,
  Loader2,
  MessageCircle,
  Phone,
  Plus,
  Search,
  Target,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { LeadCaptureJobsBanner } from "@/components/leads/lead-capture-jobs-banner";
import {
  EmptyState,
  ErrorState,
  InlineRoutePendingState,
} from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SpeakToFillButton } from "@/components/ui/speak-to-fill-button";
import { mergeSpokenText } from "@/lib/mobile/voice-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TablePagination } from "@/components/ui/table-pagination";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/context/workspace-context";
import {
  ProjectSelectorField,
  resolveProjectSelectionOnWorkspaceChange,
  type ProjectOption,
} from "@/components/projects/project-selector-field";
import {
  resolveDefaultDestinationWorkspaceId,
  WorkspaceDestinationField,
} from "@/components/workspace/workspace-destination-field";
import {
  createLeadAction,
  updateLeadStageAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { formatCurrency } from "@/lib/format";
import {
  COMPACT_SELECT_CLASS,
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  LEAD_PRIORITIES,
  LEAD_SOURCES,
  LEAD_STAGES,
} from "@/lib/validation/business-constants";

const LEADS_PAGE_SIZE = 25;
import type {
  LeadPriority,
  LeadRecord,
  LeadSource,
  LeadStage,
} from "@/types/workspace";

const STAGE_LABELS: Record<LeadStage, string> = {
  new: "New",
  contacted: "Contacted",
  follow_up: "Follow-up",
  qualified: "Qualified",
  negotiation: "Negotiation",
  converted: "Converted",
  lost: "Lost",
};

type FollowUpFilter = "all" | "today" | "overdue" | "upcoming" | "week";

function waUrl(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D+/g, "");
  if (!digits) return null;
  return `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}`;
}

export function LeadsManager({
  initialLeads,
  initialProjects = [],
  schemaPending,
  errorMessage,
}: {
  initialLeads: LeadRecord[];
  initialProjects?: ProjectOption[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const handleLeadCaptureCompleted = React.useCallback(() => {
    invalidateModulesForDomain("lead");
    router.refresh();
  }, [router]);
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const hasLoadError = schemaPending || Boolean(errorMessage);

  const [optimisticLeads, setOptimisticLeads] = React.useState<LeadRecord[]>([]);
  const [stageOverrides, setStageOverrides] = React.useState<
    Record<string, { fromStage: LeadStage; nextStage: LeadStage }>
  >({});

  const localLeads = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingIds = new Set(initialLeads.map((l) => l.id));
    const pending = optimisticLeads.filter(
      (l) => !existingIds.has(l.id) && scopeSet.has(l.workspaceId),
    );
    return [...pending, ...initialLeads].map((l) => {
      const ov = stageOverrides[l.id];
      if (ov && l.stage === ov.fromStage) {
        return { ...l, stage: ov.nextStage };
      }
      return l;
    });
  }, [initialLeads, optimisticLeads, stageOverrides, scopedWorkspaceIds]);

  React.useEffect(() => {
    function handleMutated(event: Event) {
      event.preventDefault();
      router.refresh();
    }
    window.addEventListener("business-os:record-mutated", handleMutated);
    return () => {
      window.removeEventListener("business-os:record-mutated", handleMutated);
    };
  }, [router]);

  const [viewMode, setViewMode] = React.useState<"kanban" | "list">("list");
  const [followUpFilter, setFollowUpFilter] =
    React.useState<FollowUpFilter>("all");
  const [workspaceFilter, setWorkspaceFilter] = React.useState("all");
  const [search, setSearch] = React.useState("");
  const deferredSearch = React.useDeferredValue(search);
  const [pageState, setPageState] = React.useState({ key: "", page: 1 });
  const [addOpen, setAddOpen] = React.useState(false);

  // Form state
  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState("");
  const [projectId, setProjectId] = React.useState("");
  const [localProjects, setLocalProjects] = React.useState<ProjectOption[]>([]);
  const allProjects = React.useMemo(() => {
    const map = new Map<string, ProjectOption>();
    for (const p of initialProjects) map.set(p.id, p);
    for (const p of localProjects) map.set(p.id, p);
    return Array.from(map.values());
  }, [initialProjects, localProjects]);
  const [leadName, setLeadName] = React.useState("");
  const [mobile, setMobile] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [source, setSource] = React.useState<LeadSource>("phone");
  const [interest, setInterest] = React.useState("");
  const [location, setLocation] = React.useState("");
  const [budget, setBudget] = React.useState("");
  const [expectedValue, setExpectedValue] = React.useState("");
  const [priority, setPriority] = React.useState<LeadPriority>("warm");
  const [stage, setStage] = React.useState<LeadStage>("new");
  const [nextFollowUpAt, setNextFollowUpAt] = React.useState("");
  const [requirements, setRequirements] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  function openAdd() {
    const nextWs = resolveDefaultDestinationWorkspaceId(
      workspaces,
      activeWorkspace,
    );
    setTargetWorkspaceId(nextWs);
    setProjectId("");
    setErr(null);
    setAddOpen(true);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!targetWorkspaceId) {
      setErr("Choose a company or workspace.");
      return;
    }
    setSaving(true);
    setErr(null);
    const res = await createLeadAction({
      workspaceId: targetWorkspaceId,
      leadName,
      mobile,
      email,
      source,
      interest,
      location,
      budget: budget ? Number(budget) : undefined,
      expectedValue: expectedValue ? Number(expectedValue) : undefined,
      priority,
      stage,
      nextFollowUpAt,
      projectId: projectId || undefined,
      requirements,
    });
    setSaving(false);
    if (res.status === "error") {
      setErr(res.message ?? "Unable to save lead.");
      return;
    }
    const targetWs = workspaces.find((w) => w.id === targetWorkspaceId);
    const optimisticId =
      (res.data as { id?: string } | undefined)?.id ?? `temp-${Date.now()}`;
    setOptimisticLeads((prev) => [
      {
        id: optimisticId,
        workspaceId: targetWorkspaceId,
        workspaceName: targetWs?.name ?? "Workspace",
        linkedPersonId: null,
        projectId: projectId || null,
        projectName: allProjects.find((p) => p.id === projectId)?.name ?? null,
        leadName: leadName.trim(),
        mobile: mobile.trim() || null,
        email: email.trim() || null,
        source,
        interest: interest.trim() || null,
        requirements: requirements.trim() || null,
        location: location.trim() || null,
        budget: budget ? Number(budget) : null,
        expectedValue: expectedValue ? Number(expectedValue) : null,
        priority,
        stage,
        nextFollowUpAt: nextFollowUpAt || null,
        notes: null,
        convertedAt: null,
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ]);
    setLeadName("");
    setMobile("");
    setEmail("");
    setInterest("");
    setLocation("");
    setBudget("");
    setExpectedValue("");
    setNextFollowUpAt("");
    setRequirements("");
    setProjectId("");
    setAddOpen(false);
    invalidateModulesForDomain("lead");
  }

  async function handleStageChange(
    leadId: string,
    workspaceId: string,
    nextStage: LeadStage,
  ) {
    const current = localLeads.find((l) => l.id === leadId)?.stage;
    if (current) {
      setStageOverrides((prev) => ({
        ...prev,
        [leadId]: { fromStage: current, nextStage },
      }));
    }
    await updateLeadStageAction(leadId, workspaceId, nextStage);
    invalidateModulesForDomain("lead");
  }

  const filtered = React.useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const now = new Date();
    const todayStart = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    );
    const todayEnd = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999,
    );
    const weekEnd = new Date(todayEnd);
    weekEnd.setDate(weekEnd.getDate() + 7);

    return localLeads.filter((l) => {
      if (
        workspaceFilter !== "all" &&
        activeWorkspace.kind === "consolidated" &&
        l.workspaceId !== workspaceFilter
      ) {
        return false;
      }
      if (q) {
        const hit =
          l.leadName.toLowerCase().includes(q) ||
          (l.mobile ?? "").toLowerCase().includes(q) ||
          (l.interest ?? "").toLowerCase().includes(q) ||
          (l.location ?? "").toLowerCase().includes(q);
        if (!hit) return false;
      }

      if (followUpFilter === "all") return true;
      if (!l.nextFollowUpAt || l.stage === "converted" || l.stage === "lost") {
        return false;
      }
      const fu = new Date(l.nextFollowUpAt);
      if (followUpFilter === "overdue") return fu < todayStart;
      if (followUpFilter === "today") return fu >= todayStart && fu <= todayEnd;
      if (followUpFilter === "week") return fu >= todayStart && fu <= weekEnd;
      if (followUpFilter === "upcoming") return fu > todayEnd;
      return true;
    });
  }, [localLeads, deferredSearch, followUpFilter, workspaceFilter, activeWorkspace.kind]);

  const leadFilterKey = `${deferredSearch}|${followUpFilter}|${workspaceFilter}|${activeWorkspace.id}`;
  const page = pageState.key === leadFilterKey ? pageState.page : 1;
  const setPage = (nextPage: number) =>
    setPageState({ key: leadFilterKey, page: nextPage });

  const totalLeadPages = Math.max(1, Math.ceil(filtered.length / LEADS_PAGE_SIZE));
  const safeLeadPage = Math.min(page, totalLeadPages);
  const paginatedLeads = React.useMemo(
    () =>
      filtered.slice(
        (safeLeadPage - 1) * LEADS_PAGE_SIZE,
        safeLeadPage * LEADS_PAGE_SIZE,
      ),
    [filtered, safeLeadPage],
  );

  const convertedCount = localLeads.filter(
    (l) => l.stage === "converted",
  ).length;

  return (
    <div className="space-y-5">
      <LeadCaptureJobsBanner
        workspaceId={
          activeWorkspace.kind === "consolidated" ? undefined : activeWorkspace.id
        }
        onLeadCompleted={handleLeadCaptureCompleted}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.leads,
            )}
          >
            <Target className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Leads & Follow-ups
              </h1>
              <Badge variant="pink">{localLeads.length}</Badge>
              {localLeads.length > 0 && (
                <Badge variant="positive">
                  {convertedCount} converted (
                  {Math.round((convertedCount / localLeads.length) * 100)}%)
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Track inquiries, scheduled callbacks, and conversions in{" "}
              {activeWorkspace.name}.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-[var(--border)] bg-[var(--surface)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={cn(
                "inline-flex items-center gap-1 rounded-[10px] px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors",
                viewMode === "list"
                  ? "bg-[#25231F] text-[#FFFCF6]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <List className="h-3.5 w-3.5" />
              List
            </button>
            <button
              type="button"
              onClick={() => setViewMode("kanban")}
              className={cn(
                "inline-flex items-center gap-1 rounded-[10px] px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors",
                viewMode === "kanban"
                  ? "bg-[#25231F] text-[#FFFCF6]"
                  : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Pipeline
            </button>
          </div>

          <Button size="sm" onClick={openAdd}>
            <Plus className="h-4 w-4" />
            Add Lead
          </Button>
        </div>
      </div>

      {hasLoadError && (
        <SchemaPendingNotice
          moduleName="Leads & Follow-ups"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Follow-up Filters & Search */}
      <Card>
        <CardContent className="p-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["all", "All Follow-ups"],
                ["today", "Today"],
                ["overdue", "Overdue"],
                ["upcoming", "Upcoming"],
                ["week", "This Week"],
              ] as [FollowUpFilter, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFollowUpFilter(id)}
                className={cn(
                  "rounded-[10px] border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors",
                  followUpFilter === id
                    ? "border-[#25231F] bg-[#25231F] text-[#FFFCF6]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {activeWorkspace.kind === "consolidated" && (
              <select
                value={workspaceFilter}
                onChange={(e) => setWorkspaceFilter(e.target.value)}
                aria-label="Filter leads by company"
                className={COMPACT_SELECT_CLASS}
              >
                <option value="all">All companies</option>
                {workspaces
                  .filter((w) => w.kind === "company")
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </select>
            )}
            <div className="relative flex-1 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search lead, phone, location..."
                className="pl-9"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {hasLoadError && localLeads.length === 0 ? (
        <ErrorState
          title="Could not load Leads & Follow-ups"
          description={
            errorMessage ??
            "The server could not load your leads right now. No leads were deleted."
          }
          onRetry={() => router.refresh()}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Target className="h-5 w-5" />}
          title="No leads match this view."
          description="Capture inquiries, budgets, and follow-up dates to convert prospects into customers."
          actionLabel="Add Lead"
          onAction={openAdd}
        />
      ) : viewMode === "kanban" ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-4">
          {LEAD_STAGES.map((st) => {
            const stageLeads = filtered.filter((l) => l.stage === st);
            return (
              <Card key={st} tone="subtle" className="p-3">
                <div className="mb-2.5 flex items-center justify-between px-1">
                  <span className="text-xs font-semibold text-[var(--foreground)]">
                    {STAGE_LABELS[st]}
                  </span>
                  <Badge variant="pink">{stageLeads.length}</Badge>
                </div>
                <div className="space-y-2">
                  {stageLeads.map((l) => (
                    <div
                      key={l.id}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2 shadow-[0_1px_2px_rgba(37,35,31,0.03)]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <Link
                          href={`/leads/${l.id}`}
                          className="text-xs font-semibold text-[var(--foreground)] hover:text-[var(--net-text)] hover:underline"
                        >
                          {l.leadName}
                        </Link>
                        <Badge
                          variant={
                            l.priority === "hot"
                              ? "negative"
                              : l.priority === "warm"
                                ? "warning"
                                : "neutral"
                          }
                          className="text-[10px]"
                        >
                          {l.priority}
                        </Badge>
                      </div>
                      {l.interest && (
                        <p className="text-[11px] text-[var(--muted-foreground)] line-clamp-2">
                          {l.interest}
                        </p>
                      )}
                      {l.budget !== null && (
                        <div className="text-[11px] font-semibold tabular-nums text-[var(--foreground)]">
                          Budget: {formatCurrency(l.budget)}
                        </div>
                      )}
                      <div className="pt-1.5 border-t border-[var(--border)] flex items-center justify-between gap-1">
                        <select
                          value={l.stage}
                          onChange={(e) =>
                            handleStageChange(
                              l.id,
                              l.workspaceId,
                              e.target.value as LeadStage,
                            )
                          }
                          className="h-7 rounded-[8px] border border-[var(--border)] bg-[var(--surface-subtle)] px-1.5 text-[11px] font-medium text-[var(--foreground)]"
                        >
                          {LEAD_STAGES.map((opt) => (
                            <option key={opt} value={opt}>
                              {STAGE_LABELS[opt]}
                            </option>
                          ))}
                        </select>
                        <Link
                          href={`/leads/${l.id}`}
                          className="text-[11px] font-medium text-[var(--net-text)] hover:underline"
                        >
                          Open
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <>
          <div className="space-y-2.5">
            {paginatedLeads.map((l) => {
            const wa = waUrl(l.mobile);
            return (
              <Card key={l.id} className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/leads/${l.id}`}
                        className="text-sm font-semibold text-[var(--foreground)] hover:text-[var(--net-text)] hover:underline"
                      >
                        {l.leadName}
                      </Link>
                      <Badge variant="outline">{l.workspaceName}</Badge>
                      {l.projectName && (
                        <Badge variant="info">{l.projectName}</Badge>
                      )}
                      <Badge
                        variant={
                          l.priority === "hot"
                            ? "negative"
                            : l.priority === "warm"
                              ? "warning"
                              : "neutral"
                        }
                      >
                        {l.priority}
                      </Badge>
                      <Badge variant="pink">{STAGE_LABELS[l.stage]}</Badge>
                    </div>
                    <div className="text-xs text-[var(--muted-foreground)]">
                      {[
                        l.interest,
                        l.location,
                        l.budget !== null
                          ? `Budget ${formatCurrency(l.budget)}`
                          : null,
                        `Source: ${l.source.replace("_", " ")}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {l.mobile && (
                      <a
                        href={`tel:${l.mobile}`}
                        className="inline-flex h-8 items-center gap-1 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)]"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </a>
                    )}
                    {wa && (
                      <a
                        href={wa}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-8 items-center gap-1 rounded-[10px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-2.5 text-xs font-medium text-[var(--money-in-text)] transition-colors hover:opacity-85"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </a>
                    )}
                    <select
                      value={l.stage}
                      onChange={(e) =>
                        handleStageChange(
                          l.id,
                          l.workspaceId,
                          e.target.value as LeadStage,
                        )
                      }
                      aria-label="Lead stage"
                      className="h-8 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs font-medium text-[var(--foreground)]"
                    >
                      {LEAD_STAGES.map((st) => (
                        <option key={st} value={st}>
                          {STAGE_LABELS[st]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </Card>
            );
          })}
          </div>
          <TablePagination
            page={safeLeadPage}
            totalPages={totalLeadPages}
            totalItems={filtered.length}
            pageSize={LEADS_PAGE_SIZE}
            onPageChange={setPage}
            label="leads"
          />
        </>
      )}

      {/* Add Lead Modal */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Add Lead</DialogTitle>
            <DialogDescription>
              Capture an inquiry and schedule its next follow-up.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-3.5 p-5 pt-4">
            <WorkspaceDestinationField
              id="add-lead-workspace"
              label="Company / Workspace *"
              value={targetWorkspaceId}
              onChange={(nextWs) => {
                setTargetWorkspaceId(nextWs);
                setProjectId((prev) =>
                  resolveProjectSelectionOnWorkspaceChange(
                    allProjects,
                    nextWs,
                    prev,
                  ),
                );
              }}
            />

            <ProjectSelectorField
              id="add-lead-project"
              label="Related Project (optional)"
              workspaceId={targetWorkspaceId}
              workspaces={workspaces}
              projects={allProjects}
              value={projectId}
              onChange={setProjectId}
              onProjectCreated={(created) =>
                setLocalProjects((prev) => [
                  created,
                  ...prev.filter((p) => p.id !== created.id),
                ])
              }
            />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    Lead Name *
                  </label>
                  <SpeakToFillButton
                    compact
                    prompt="Speak lead name"
                    onTranscript={(spoken) =>
                      setLeadName((prev) => mergeSpokenText(prev, spoken))
                    }
                  />
                </div>
                <Input
                  required
                  value={leadName}
                  onChange={(e) => setLeadName(e.target.value)}
                  autoFocus
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Mobile
                </label>
                <Input
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Source
                </label>
                <select
                  value={source}
                  onChange={(e) => setSource(e.target.value as LeadSource)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {LEAD_SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace("_", " ")}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Priority
                </label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as LeadPriority)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {LEAD_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Stage
                </label>
                <select
                  value={stage}
                  onChange={(e) => setStage(e.target.value as LeadStage)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {LEAD_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {STAGE_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                placeholder="Interested property / product"
                value={interest}
                onChange={(e) => setInterest(e.target.value)}
              />
              <Input
                placeholder="Location"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Input
                type="number"
                min="0"
                placeholder="Budget (₹)"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
              <Input
                type="number"
                min="0"
                placeholder="Expected value (₹)"
                value={expectedValue}
                onChange={(e) => setExpectedValue(e.target.value)}
              />
              <Input
                type="datetime-local"
                value={nextFollowUpAt}
                onChange={(e) => setNextFollowUpAt(e.target.value)}
                aria-label="Next follow-up"
              />
            </div>

            <Input
              type="email"
              placeholder="Email (optional)"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />

            <Textarea
              rows={2}
              placeholder="Requirements or notes"
              value={requirements}
              onChange={(e) => setRequirements(e.target.value)}
            />

            {err && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {err}
              </p>
            )}

            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAddOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Lead
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function LeadsCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: LeadRecord[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="leads"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function LeadsCachedFallback() {
  const cached = useCachedModuleSnapshot<LeadRecord[]>("leads");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Leads & Follow-ups"
        description="Loading inquiries and follow-up pipeline..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <LeadsManager
        initialLeads={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}

