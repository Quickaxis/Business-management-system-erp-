"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  FileText,
  History,
  Loader2,
  MapPin,
  MessageCircle,
  Mic,
  Phone,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { LeadVoiceAudioPlayer } from "@/components/leads/lead-voice-audio-player";
import {
  ProjectSelectorField,
  type ProjectOption,
} from "@/components/projects/project-selector-field";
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
import { Textarea } from "@/components/ui/textarea";
import {
  addLeadActivityAction,
  convertLeadToPersonAction,
  updateLeadDetailsAction,
  updateLeadStageAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import {
  computeNextActionRecommendation,
  extractPreferredLocationsList,
  extractStructuredCallNotes,
  extractVisitAndFollowUpSchedule,
  formatLeadBudgetDisplay,
  sanitizeLandTypeDisplay,
  type VisitScheduleStatus,
} from "@/lib/leads/lead-detail-helpers";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { LEAD_PRIORITIES, LEAD_STAGES } from "@/lib/validation/business-constants";
import type {
  DocumentMetadataRecord,
  LeadActivityRecord,
  LeadPriority,
  LeadRecord,
  LeadStage,
} from "@/types/workspace";

const VISIT_STATUS_OPTIONS: VisitScheduleStatus[] = [
  "Planned",
  "Completed",
  "Pending",
  "Not Scheduled",
];

function scheduleBadgeVariant(
  status: VisitScheduleStatus,
): "positive" | "warning" | "outline" | "neutral" {
  if (status === "Completed") return "positive";
  if (status === "Planned") return "warning";
  if (status === "Pending") return "outline";
  return "neutral";
}

function priorityBadgeVariant(
  priority: LeadPriority,
): "negative" | "warning" | "info" {
  if (priority === "hot") return "negative";
  if (priority === "warm") return "warning";
  return "info";
}

function TranscriptBlock({ transcript }: { transcript: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const isLong = transcript.length > 260;

  return (
    <div className="space-y-1.5">
      <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--foreground)]">
        {isLong && !expanded ? `${transcript.slice(0, 260)}…` : transcript}
      </p>
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="text-[11px] font-semibold text-[var(--primary)] hover:underline cursor-pointer"
        >
          {expanded ? "Show less" : "Read full transcript"}
        </button>
      )}
    </div>
  );
}

export function LeadDetailView({
  lead,
  activities,
  projects = [],
  leadDocuments = [],
}: {
  lead: LeadRecord;
  activities: LeadActivityRecord[];
  projects?: ProjectOption[];
  leadDocuments?: DocumentMetadataRecord[];
}) {
  const router = useRouter();
  const [activityType, setActivityType] = React.useState<
    "note" | "call" | "meeting" | "follow_up" | "quotation"
  >("call");
  const [summary, setSummary] = React.useState("");
  const [savingAct, setSavingAct] = React.useState(false);
  const [converting, setConverting] = React.useState(false);
  const [convertDialogOpen, setConvertDialogOpen] = React.useState(false);
  const [selectedLinkDocIds, setSelectedLinkDocIds] = React.useState<string[]>(
    [],
  );
  const shareableLeadDocs = React.useMemo(
    () => leadDocuments.filter((d) => d.category !== "audio_notes"),
    [leadDocuments],
  );
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);
  const [timelineExpanded, setTimelineExpanded] = React.useState(false);

  // Manual edit modal state
  const [editOpen, setEditOpen] = React.useState(false);
  const [savingEdit, setSavingEdit] = React.useState(false);
  const [editError, setEditError] = React.useState<string | null>(null);

  const preferredLocations = extractPreferredLocationsList(lead);
  const landmarksMentioned = lead.aiInsights?.landmarks_mentioned ?? [];
  const { primaryCards, additionalAppointments } =
    extractVisitAndFollowUpSchedule(lead);
  const structuredNotes = extractStructuredCallNotes(lead);
  const nextAction = computeNextActionRecommendation(lead);
  const budgetDisplay = formatLeadBudgetDisplay(lead);
  const safeLandType = sanitizeLandTypeDisplay(lead);
  const followUpCard = primaryCards.find((c) => c.key === "next_follow_up");
  const ai = lead.aiInsights;

  const [editName, setEditName] = React.useState(lead.leadName);
  const [editProjectId, setEditProjectId] = React.useState(
    lead.projectId ?? "",
  );
  const [editInterest, setEditInterest] = React.useState(
    lead.interest ?? ai?.property_or_product_interest ?? "",
  );
  const [editBudget, setEditBudget] = React.useState(
    lead.budget !== null ? String(lead.budget) : "",
  );
  const [editBudgetText, setEditBudgetText] = React.useState(
    ai?.budget_text ?? "",
  );
  const [editPriority, setEditPriority] = React.useState<LeadPriority>(
    lead.priority,
  );
  const [editLocationsText, setEditLocationsText] = React.useState(
    preferredLocations.join(", "),
  );
  const [editPlotSize, setEditPlotSize] = React.useState(
    ai?.plot_or_flat_size ?? "",
  );
  const [editLandType, setEditLandType] = React.useState(ai?.land_type ?? "");
  const [editTimeline, setEditTimeline] = React.useState(
    ai?.purchase_timeline ?? "",
  );
  const [editOfficeDate, setEditOfficeDate] = React.useState(
    ai?.office_visit_date ?? "",
  );
  const [editOfficeTime, setEditOfficeTime] = React.useState(
    ai?.office_visit_time ?? "",
  );
  const [editOfficePurpose, setEditOfficePurpose] = React.useState(
    ai?.office_visit_purpose ?? "",
  );
  const [editOfficeStatus, setEditOfficeStatus] =
    React.useState<VisitScheduleStatus>(
      (ai?.office_visit_status as VisitScheduleStatus) ||
        (ai?.office_visit_date ? "Planned" : "Not Scheduled"),
    );
  const [editSiteDate, setEditSiteDate] = React.useState(
    ai?.site_visit_date ?? "",
  );
  const [editSiteTime, setEditSiteTime] = React.useState(
    ai?.site_visit_time ?? "",
  );
  const [editSiteLocation, setEditSiteLocation] = React.useState(
    ai?.site_visit_location ?? "",
  );
  const [editSiteStatus, setEditSiteStatus] =
    React.useState<VisitScheduleStatus>(
      (ai?.site_visit_status as VisitScheduleStatus) ||
        (ai?.site_visit_date ? "Planned" : "Not Scheduled"),
    );
  const [editFollowUpDate, setEditFollowUpDate] = React.useState(
    ai?.suggested_follow_up_date ??
      (lead.nextFollowUpAt ? lead.nextFollowUpAt.slice(0, 10) : ""),
  );
  const [editFollowUpTime, setEditFollowUpTime] = React.useState(
    ai?.follow_up_time ?? "",
  );
  const [editFollowUpPurpose, setEditFollowUpPurpose] = React.useState(
    ai?.follow_up_purpose ?? "",
  );
  const [editFollowUpStatus, setEditFollowUpStatus] =
    React.useState<VisitScheduleStatus>(
      (ai?.follow_up_status as VisitScheduleStatus) ||
        (ai?.suggested_follow_up_date || lead.nextFollowUpAt
          ? "Planned"
          : "Not Scheduled"),
    );
  const [editNotesText, setEditNotesText] = React.useState(
    structuredNotes.join("\n"),
  );

  const digits = (lead.mobile ?? "").replace(/\D+/g, "");
  const waHref = digits
    ? `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}`
    : null;

  function openEditDialog() {
    setEditError(null);
    setEditName(lead.leadName);
    setEditInterest(lead.interest ?? ai?.property_or_product_interest ?? "");
    setEditBudget(lead.budget !== null ? String(lead.budget) : "");
    setEditBudgetText(ai?.budget_text ?? "");
    setEditPriority(lead.priority);
    setEditLocationsText(preferredLocations.join(", "));
    setEditPlotSize(ai?.plot_or_flat_size ?? "");
    setEditLandType(ai?.land_type ?? "");
    setEditTimeline(ai?.purchase_timeline ?? "");
    setEditOfficeDate(ai?.office_visit_date ?? "");
    setEditOfficeTime(ai?.office_visit_time ?? "");
    setEditOfficePurpose(ai?.office_visit_purpose ?? "");
    setEditOfficeStatus(
      (ai?.office_visit_status as VisitScheduleStatus) ||
        (ai?.office_visit_date ? "Planned" : "Not Scheduled"),
    );
    setEditSiteDate(ai?.site_visit_date ?? "");
    setEditSiteTime(ai?.site_visit_time ?? "");
    setEditSiteLocation(ai?.site_visit_location ?? "");
    setEditSiteStatus(
      (ai?.site_visit_status as VisitScheduleStatus) ||
        (ai?.site_visit_date ? "Planned" : "Not Scheduled"),
    );
    setEditFollowUpDate(
      ai?.suggested_follow_up_date ??
        (lead.nextFollowUpAt ? lead.nextFollowUpAt.slice(0, 10) : ""),
    );
    setEditFollowUpTime(ai?.follow_up_time ?? "");
    setEditFollowUpPurpose(ai?.follow_up_purpose ?? "");
    setEditFollowUpStatus(
      (ai?.follow_up_status as VisitScheduleStatus) ||
        (ai?.suggested_follow_up_date || lead.nextFollowUpAt
          ? "Planned"
          : "Not Scheduled"),
    );
    setEditNotesText(structuredNotes.join("\n"));
    setEditOpen(true);
  }

  async function handleSaveDetails(e: React.FormEvent) {
    e.preventDefault();
    setEditError(null);
    setSavingEdit(true);

    const parsedLocations = editLocationsText
      .split(/[,;\n|]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedBudget =
      editBudget.trim() !== "" && Number.isFinite(Number(editBudget))
        ? Number(editBudget)
        : null;

    const res = await updateLeadDetailsAction({
      leadId: lead.id,
      workspaceId: lead.workspaceId,
      leadName: editName.trim(),
      interest: editInterest.trim() || null,
      budget: parsedBudget,
      budgetText: editBudgetText.trim() || null,
      priority: editPriority,
      preferredLocations: parsedLocations,
      plotOrFlatSize: editPlotSize.trim() || null,
      landType: editLandType.trim() || null,
      purchaseTimeline: editTimeline.trim() || null,
      officeVisitDate: editOfficeDate.trim() || null,
      officeVisitTime: editOfficeTime.trim() || null,
      officeVisitPurpose: editOfficePurpose.trim() || null,
      officeVisitStatus: editOfficeStatus,
      siteVisitDate: editSiteDate.trim() || null,
      siteVisitTime: editSiteTime.trim() || null,
      siteVisitLocation: editSiteLocation.trim() || null,
      siteVisitStatus: editSiteStatus,
      nextFollowUpDate: editFollowUpDate.trim() || null,
      followUpTime: editFollowUpTime.trim() || null,
      followUpPurpose: editFollowUpPurpose.trim() || null,
      followUpStatus: editFollowUpStatus,
      projectId: editProjectId || null,
      requirementsNotes: editNotesText.trim() || null,
    });

    setSavingEdit(false);
    if (res.status === "error") {
      setEditError(res.message ?? "Unable to save lead details.");
      return;
    }

    setEditOpen(false);
    setStatusMsg("Customer details updated and confirmed.");
    invalidateModulesForDomain("lead");
    router.refresh();
  }

  async function handleLogActivity(e: React.FormEvent) {
    e.preventDefault();
    if (!summary.trim()) return;
    setSavingAct(true);
    await addLeadActivityAction({
      workspaceId: lead.workspaceId,
      leadId: lead.id,
      activityType,
      summary,
    });
    setSavingAct(false);
    setSummary("");
    router.refresh();
  }

  async function runConvert(linkDocumentIds?: string[]) {
    setConverting(true);
    setStatusMsg(null);
    const res = await convertLeadToPersonAction(
      lead.id,
      lead.workspaceId,
      linkDocumentIds,
    );
    setConverting(false);
    setConvertDialogOpen(false);
    setStatusMsg(res.message ?? null);
    if (res.status !== "error") {
      invalidateModulesForDomain("lead");
      invalidateModulesForDomain("person");
    }
    router.refresh();
  }

  function handleConvert() {
    if (shareableLeadDocs.length > 0) {
      setSelectedLinkDocIds(shareableLeadDocs.map((d) => d.id));
      setConvertDialogOpen(true);
      return;
    }
    void runConvert();
  }

  const primaryLocationLabel =
    preferredLocations.length > 0 ? preferredLocations[0] : lead.location;

  return (
    <div className="space-y-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:pb-4 lg:flex lg:h-[calc(100dvh-7.5rem)] lg:flex-col lg:gap-4 lg:space-y-0 lg:overflow-hidden lg:pb-0">
      {/* A. Header — Customer Profile */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 shadow-2xs lg:shrink-0">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-2">
            <Link
              href="/leads"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Leads &amp; Follow-ups
            </Link>

            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                {lead.leadName}
              </h1>
              <Badge variant="outline">{lead.workspaceName}</Badge>
              {lead.projectName && (
                <Badge variant="info">{lead.projectName}</Badge>
              )}
              <Badge variant="pink" className="capitalize">
                {lead.stage.replace("_", " ")}
              </Badge>
              <Badge
                variant={priorityBadgeVariant(lead.priority)}
                className="capitalize"
              >
                {lead.priority}
              </Badge>
              <Badge variant="neutral" className="capitalize">
                {lead.source.replace("_", " ")}
              </Badge>
              {lead.aiScore !== null && lead.aiScore !== undefined && (
                <Badge variant="info">AI Score {lead.aiScore}/100</Badge>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
              <span className="font-medium text-[var(--foreground)]">
                Next:
              </span>
              <span className="truncate">{nextAction.compactLabel}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={openEditDialog}
            >
              <Edit3 className="h-3.5 w-3.5" />
              Edit Details
            </Button>
            {lead.mobile && (
              <a
                href={`tel:${lead.mobile}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <Phone className="h-3.5 w-3.5" />
                Call
              </a>
            )}
            {waHref && (
              <a
                href={waHref}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <MessageCircle className="h-3.5 w-3.5 text-[var(--money-in-accent)]" />
                WhatsApp
              </a>
            )}
            {lead.linkedPersonId ? (
              <Link
                href={`/people/${lead.linkedPersonId}`}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                <UserCheck className="h-3.5 w-3.5 text-[var(--money-in-accent)]" />
                View Linked Person
              </Link>
            ) : (
              <Button size="sm" onClick={handleConvert} disabled={converting}>
                {converting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <UserCheck className="h-3.5 w-3.5" />
                Convert to Person
              </Button>
            )}
          </div>
        </div>
      </div>

      {statusMsg && (
        <div className="flex items-center gap-2 rounded-2xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3.5 py-2.5 text-xs text-[var(--money-in-text)]">
          <CheckCircle2 className="h-4 w-4 text-[var(--money-in-accent)]" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* B. Left Sidebar + C. Main Customer Intelligence Dashboard */}
      <div className="grid grid-cols-1 gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-3 lg:overflow-hidden">
        {/* Left Sidebar — Lead Information (stays visible while right dashboard scrolls on desktop) */}
        <Card className="lg:col-span-1 h-fit lg:max-h-full lg:overflow-y-auto">
          <CardHeader className="border-b border-[var(--border)] bg-[#FBE4EF]/45 pb-3">
            <CardTitle className="text-[#6E2E4E]">Lead Details</CardTitle>
            <CardDescription>Contact &amp; pipeline overview</CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-3 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-[var(--muted-foreground)]">Phone</span>
              <span className="font-medium tabular-nums text-[var(--foreground)]">
                {lead.mobile ?? "—"}
              </span>
            </div>
            {lead.email && (
              <div className="flex justify-between gap-2">
                <span className="text-[var(--muted-foreground)]">Email</span>
                <span className="truncate text-[var(--foreground)]">
                  {lead.email}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span className="text-[var(--muted-foreground)]">Source</span>
              <span className="font-medium capitalize text-[var(--foreground)]">
                {lead.source.replace("_", " ")}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--muted-foreground)]">
                Property Interest
              </span>
              <span className="text-right font-medium text-[var(--foreground)]">
                {lead.interest ?? ai?.property_or_product_interest ?? "—"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--muted-foreground)]">Budget</span>
              <span className="font-semibold tabular-nums text-[var(--foreground)]">
                {budgetDisplay}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--muted-foreground)]">Priority</span>
              <span className="font-medium capitalize text-[var(--foreground)]">
                {lead.priority}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--muted-foreground)]">
                Next Follow-up
              </span>
              <span className="tabular-nums text-[var(--foreground)]">
                {followUpCard?.dateLabel ?? "Not Scheduled"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--muted-foreground)]">
                Primary Location
              </span>
              <span className="text-right text-[var(--foreground)]">
                {primaryLocationLabel ?? "—"}
              </span>
            </div>
            <div className="pt-2 border-t border-[var(--border)]">
              <label className="mb-1.5 block text-[11px] font-medium text-[var(--foreground)]">
                Pipeline Stage
              </label>
              <select
                value={lead.stage}
                onChange={async (e) => {
                  const res = await updateLeadStageAction(
                    lead.id,
                    lead.workspaceId,
                    e.target.value as LeadStage,
                  );
                  if (res.status !== "error") {
                    invalidateModulesForDomain("lead");
                  }
                  router.refresh();
                }}
                className={SELECT_CONTROL_CLASS}
              >
                {LEAD_STAGES.map((st) => (
                  <option key={st} value={st}>
                    {st.replace("_", " ")}
                  </option>
                ))}
              </select>
            </div>
          </CardContent>
        </Card>

        {/* Main Content — Customer Intelligence Dashboard (scrolls independently on desktop) */}
        <div className="space-y-4 lg:col-span-2 lg:min-h-0 lg:overflow-y-auto lg:pr-1.5 lg:pb-4">
          {/* 5. Prominent Next Action Card */}
          <Card className="border-[var(--primary)]/30 bg-[var(--primary)]/5">
            <CardContent className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--primary)]">
                    Next Action
                  </span>
                  <Badge variant={nextAction.isSuggestedOnly ? "outline" : "warning"}>
                    {nextAction.isSuggestedOnly
                      ? "Suggested Step"
                      : "Scheduled"}
                  </Badge>
                </div>
                <p className="text-sm font-semibold text-[var(--foreground)]">
                  {nextAction.headline}
                </p>
                <p className="text-xs text-[var(--muted-foreground)]">
                  {nextAction.detail}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openEditDialog}
                className="shrink-0"
              >
                <Edit3 className="h-3.5 w-3.5" />
                Update Schedule
              </Button>
            </CardContent>
          </Card>

          {/* 2. Customer Requirements — Structured Information */}
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-[var(--primary)]" />
                    Customer Requirements
                  </CardTitle>
                  <CardDescription>
                    Structured property, budget, land type, and locality preferences.
                  </CardDescription>
                </div>
                {ai?.confirmed_by_user ? (
                  <Badge variant="positive">Confirmed by Team</Badge>
                ) : ai ? (
                  <Badge variant="outline">AI Extracted</Badge>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Property Type
                  </p>
                  <p className="mt-0.5 font-semibold text-[var(--foreground)]">
                    {lead.interest ?? ai?.property_or_product_interest ?? "Not specified"}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Budget &amp; Pricing Notes
                  </p>
                  <p className="mt-0.5 font-semibold tabular-nums text-[var(--foreground)]">
                    {budgetDisplay}
                  </p>
                  {ai?.budget_text && budgetDisplay !== ai.budget_text && (
                    <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                      {ai.budget_text}
                    </p>
                  )}
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Plot / Land Size
                  </p>
                  <p className="mt-0.5 font-semibold text-[var(--foreground)]">
                    {ai?.plot_or_flat_size ?? "Not specified"}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Land Type &amp; Legal
                  </p>
                  <p className="mt-0.5 font-semibold text-[var(--foreground)]">
                    {safeLandType ?? "Not specified"}
                  </p>
                  {ai?.legal_terms && ai.legal_terms.length > 0 && (
                    <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                      {ai.legal_terms.join(", ")}
                    </p>
                  )}
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Purchase Timeline
                  </p>
                  <p className="mt-0.5 font-semibold text-[var(--foreground)]">
                    {ai?.purchase_timeline ?? "Not specified"}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Priority
                  </p>
                  <p className="mt-0.5 font-semibold capitalize text-[var(--foreground)]">
                    {lead.priority}
                  </p>
                </div>
              </div>

              {/* Multiple Preferred Locations */}
              <div className="space-y-2 border-t border-[var(--border)] pt-3">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                  <MapPin className="h-3.5 w-3.5" />
                  Preferred Locations ({preferredLocations.length})
                </p>
                {preferredLocations.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {preferredLocations.map((loc) => (
                      <Badge key={loc} variant="outline" className="font-medium">
                        {loc}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-[var(--muted-foreground)]">
                    No preferred locations recorded yet.
                  </p>
                )}
                {landmarksMentioned.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] text-[var(--muted-foreground)]">
                      Landmarks mentioned:
                    </span>
                    {landmarksMentioned.map((lm) => (
                      <Badge key={lm} variant="neutral">
                        {lm}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* 3. Visit & Follow-up Schedule */}
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-[var(--primary)]" />
                Visit &amp; Follow-up Schedule
              </CardTitle>
              <CardDescription>
                Separate tracking for office visits, site visits, and follow-up calls.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {primaryCards.map((entry) => (
                  <div
                    key={entry.key}
                    className="flex flex-col justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--foreground)]">
                        {entry.label}
                      </span>
                      <Badge variant={scheduleBadgeVariant(entry.status)}>
                        {entry.status}
                      </Badge>
                    </div>
                    <div className="space-y-0.5">
                      <p className="text-sm font-semibold tabular-nums text-[var(--foreground)]">
                        {entry.dateLabel ?? "Not Scheduled"}
                      </p>
                      {entry.timeLabel && (
                        <p className="text-[11px] text-[var(--muted-foreground)]">
                          Time: {entry.timeLabel}
                        </p>
                      )}
                      {entry.detailLabel && (
                        <p className="text-[11px] text-[var(--muted-foreground)]">
                          {entry.detailLabel}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {additionalAppointments.length > 0 && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {additionalAppointments.map((entry) => (
                    <div
                      key={entry.key}
                      className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                    >
                      <span className="font-medium text-[var(--muted-foreground)]">
                        {entry.label}
                      </span>
                      <span className="font-semibold tabular-nums text-[var(--foreground)]">
                        {entry.dateLabel}
                        {entry.timeLabel ? ` · ${entry.timeLabel}` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* 4. Customer Notes & Requirements Summary */}
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle>Customer Notes &amp; Requirements Summary</CardTitle>
              <CardDescription>
                Structured requirements and key conversation points (kept separate from raw transcript).
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-4 text-xs">
              {structuredNotes.length > 0 ? (
                <ul className="list-disc space-y-1.5 pl-4 leading-relaxed text-[var(--foreground)]">
                  {structuredNotes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[var(--muted-foreground)]">
                  No structured customer notes captured yet. Use Edit Details to add requirements.
                </p>
              )}
            </CardContent>
          </Card>

          {/* 6. AI Lead Intelligence */}
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[var(--primary)]" />
                    AI Lead Intelligence
                  </CardTitle>
                  <CardDescription>
                    Score rationale, buying signals, objections, and extraction confidence.
                  </CardDescription>
                </div>
                {lead.aiScore !== null && lead.aiScore !== undefined && (
                  <Badge variant="pink">{lead.aiScore}/100</Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-3 text-xs">
              {ai ? (
                <>
                  {ai.lead_score_explanation && (
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                      <p className="text-[11px] font-semibold text-[var(--foreground)]">
                        Score Reasoning
                      </p>
                      <p className="mt-1 leading-relaxed text-[var(--muted-foreground)]">
                        {ai.lead_score_explanation}
                      </p>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <p className="font-semibold text-[var(--foreground)]">
                        Purchase Intent
                      </p>
                      <p className="text-[var(--muted-foreground)]">
                        {ai.customer_intent ?? "Not explicitly stated."}
                      </p>
                    </div>
                    <div className="space-y-1">
                      <p className="font-semibold text-[var(--foreground)]">
                        Suggested Next Action
                      </p>
                      <p className="text-[var(--muted-foreground)]">
                        {ai.recommended_next_action ?? "Follow up with customer."}
                      </p>
                    </div>
                  </div>

                  {ai.customer_statements && ai.customer_statements.length > 0 && (
                    <div className="space-y-1">
                      <p className="font-semibold text-[var(--foreground)]">
                        Buying Signals &amp; Customer Statements
                      </p>
                      <ul className="list-disc space-y-0.5 pl-4 text-[var(--muted-foreground)]">
                        {ai.customer_statements.map((st, idx) => (
                          <li key={idx}>{st}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {ai.customer_objections && ai.customer_objections.length > 0 && (
                    <div className="space-y-1">
                      <p className="font-semibold text-[var(--foreground)]">
                        Objections &amp; Conditions
                      </p>
                      <ul className="list-disc space-y-0.5 pl-4 text-[var(--muted-foreground)]">
                        {ai.customer_objections.map((obj, idx) => (
                          <li key={idx}>{obj}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {ai.field_confidence && (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] pt-3">
                      <span className="text-[11px] text-[var(--muted-foreground)]">
                        Confidence:
                      </span>
                      {ai.confirmed_by_user && (
                        <Badge variant="positive">Team Confirmed</Badge>
                      )}
                      {ai.field_confidence.overall && (
                        <Badge variant="outline">
                          Overall: {ai.field_confidence.overall}
                        </Badge>
                      )}
                      {ai.field_confidence.location && (
                        <Badge variant="outline">
                          Location: {ai.field_confidence.location}
                        </Badge>
                      )}
                      {ai.field_confidence.budget && (
                        <Badge variant="outline">
                          Budget: {ai.field_confidence.budget}
                        </Badge>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <p className="text-[var(--muted-foreground)]">
                  No AI intelligence captured for this lead yet. Manually entered lead fields remain preserved.
                </p>
              )}
            </CardContent>
          </Card>

          {/* 7. Voice Recording & Transcript */}
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="flex items-center gap-2">
                <Mic className="h-4 w-4 text-[var(--primary)]" />
                Voice Recording &amp; Transcript
              </CardTitle>
              <CardDescription>
                Original private audio recording and verbatim spoken transcript.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-4 space-y-3 text-xs">
              {lead.voiceCaptures && lead.voiceCaptures.length > 0 ? (
                lead.voiceCaptures.map((vc) => (
                  <div
                    key={vc.id}
                    className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3"
                  >
                    <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                      <span>Private Audio Note</span>
                      <span>
                        {new Date(vc.createdAt).toLocaleString("en-IN", {
                          timeZone: "Asia/Kolkata",
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    {vc.documentId && (
                      <LeadVoiceAudioPlayer
                        documentId={vc.documentId}
                        initialDurationSeconds={vc.durationSeconds}
                      />
                    )}
                    {vc.transcript && (
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                          Original Transcript (Verbatim)
                        </p>
                        <TranscriptBlock transcript={vc.transcript} />
                      </div>
                    )}
                  </div>
                ))
              ) : (
                <p className="text-[var(--muted-foreground)]">
                  No voice recordings attached to this lead.
                </p>
              )}
            </CardContent>
          </Card>

          {/* 9. Compact Collapsible Activity & Updates */}
          <Card>
            <button
              type="button"
              onClick={() => setTimelineExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <History className="h-4 w-4 text-[var(--muted-foreground)]" />
                Activity &amp; Updates ({activities.length})
              </span>
              {timelineExpanded ? (
                <ChevronUp className="h-4 w-4 text-[var(--muted-foreground)]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[var(--muted-foreground)]" />
              )}
            </button>

            {timelineExpanded && (
              <CardContent className="border-t border-[var(--border)] pt-4 space-y-4">
                <form onSubmit={handleLogActivity} className="space-y-2.5">
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={activityType}
                      onChange={(e) =>
                        setActivityType(
                          e.target.value as
                            | "note"
                            | "call"
                            | "meeting"
                            | "follow_up"
                            | "quotation",
                        )
                      }
                      className="h-9 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--foreground)]"
                    >
                      <option value="call">Call</option>
                      <option value="follow_up">Follow-up</option>
                      <option value="meeting">Meeting</option>
                      <option value="quotation">Quotation</option>
                      <option value="note">Note</option>
                    </select>
                    <Button type="submit" size="sm" disabled={savingAct}>
                      {savingAct && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Log Activity
                    </Button>
                  </div>
                  <Textarea
                    rows={2}
                    required
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    placeholder="Write call outcome, meeting note, or follow-up summary..."
                  />
                </form>

                <div className="divide-y divide-[var(--border)]">
                  {activities.map((a) => (
                    <div key={a.id} className="py-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <Badge variant="pink">
                          {a.activityType.replace("_", " ")}
                        </Badge>
                        <span className="text-[11px] text-[var(--muted-foreground)]">
                          {new Date(a.createdAt).toLocaleString("en-IN", {
                            timeZone: "Asia/Kolkata",
                            day: "numeric",
                            month: "short",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[var(--foreground)]">
                        {a.summary}
                      </p>
                    </div>
                  ))}
                </div>
              </CardContent>
            )}
          </Card>
        </div>
      </div>

      {/* 8. Manual Edit Dialog for AI-Extracted & Confirmed Fields */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit Customer Requirements &amp; Schedule</DialogTitle>
            <DialogDescription>
              Confirmed edits are preserved across future voice recordings. Original transcripts and recordings remain unchanged.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveDetails} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium">Customer Name *</label>
                <Input
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Property Type / Interest</label>
                <Input
                  value={editInterest}
                  onChange={(e) => setEditInterest(e.target.value)}
                  placeholder="Land, Residential Plot, Flat..."
                />
              </div>
              <div className="sm:col-span-2">
                <ProjectSelectorField
                  id="edit-lead-project"
                  label="Related Project (optional)"
                  workspaceId={lead.workspaceId}
                  projects={projects}
                  value={editProjectId}
                  onChange={setEditProjectId}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Budget (₹)</label>
                <Input
                  type="number"
                  min="0"
                  value={editBudget}
                  onChange={(e) => setEditBudget(e.target.value)}
                  placeholder="e.g. 2000000"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Budget Notes</label>
                <Input
                  value={editBudgetText}
                  onChange={(e) => setEditBudgetText(e.target.value)}
                  placeholder="e.g. around 20 lakhs, negotiable"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Plot / Land Size</label>
                <Input
                  value={editPlotSize}
                  onChange={(e) => setEditPlotSize(e.target.value)}
                  placeholder="e.g. 2 Katha"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Land Type &amp; Legal</label>
                <Input
                  value={editLandType}
                  onChange={(e) => setEditLandType(e.target.value)}
                  placeholder="e.g. Miyadi Patta"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Purchase Timeline</label>
                <Input
                  value={editTimeline}
                  onChange={(e) => setEditTimeline(e.target.value)}
                  placeholder="e.g. Within 1 month"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Priority</label>
                <select
                  value={editPriority}
                  onChange={(e) => setEditPriority(e.target.value as LeadPriority)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {LEAD_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium">
                Preferred Locations (comma-separated)
              </label>
              <Input
                value={editLocationsText}
                onChange={(e) => setEditLocationsText(e.target.value)}
                placeholder="e.g. Bongal Gaon, Khanikar, Hatimora"
              />
            </div>

            {/* Separate Office Visit, Site Visit, Follow-up */}
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 sm:grid-cols-3">
              <div className="space-y-2">
                <p className="font-semibold">Office Visit</p>
                <Input
                  type="date"
                  value={editOfficeDate}
                  onChange={(e) => setEditOfficeDate(e.target.value)}
                />
                <Input
                  value={editOfficeTime}
                  onChange={(e) => setEditOfficeTime(e.target.value)}
                  placeholder="Time (optional)"
                />
                <Input
                  value={editOfficePurpose}
                  onChange={(e) => setEditOfficePurpose(e.target.value)}
                  placeholder="Visit purpose"
                />
                <select
                  value={editOfficeStatus}
                  onChange={(e) =>
                    setEditOfficeStatus(e.target.value as VisitScheduleStatus)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {VISIT_STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <p className="font-semibold">Site Visit</p>
                <Input
                  type="date"
                  value={editSiteDate}
                  onChange={(e) => setEditSiteDate(e.target.value)}
                />
                <Input
                  value={editSiteTime}
                  onChange={(e) => setEditSiteTime(e.target.value)}
                  placeholder="Time (optional)"
                />
                <Input
                  value={editSiteLocation}
                  onChange={(e) => setEditSiteLocation(e.target.value)}
                  placeholder="Site / property location"
                />
                <select
                  value={editSiteStatus}
                  onChange={(e) =>
                    setEditSiteStatus(e.target.value as VisitScheduleStatus)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {VISIT_STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <p className="font-semibold">Next Follow-up</p>
                <Input
                  type="date"
                  value={editFollowUpDate}
                  onChange={(e) => setEditFollowUpDate(e.target.value)}
                />
                <Input
                  value={editFollowUpTime}
                  onChange={(e) => setEditFollowUpTime(e.target.value)}
                  placeholder="Time (optional)"
                />
                <Input
                  value={editFollowUpPurpose}
                  onChange={(e) => setEditFollowUpPurpose(e.target.value)}
                  placeholder="Follow-up purpose"
                />
                <select
                  value={editFollowUpStatus}
                  onChange={(e) =>
                    setEditFollowUpStatus(e.target.value as VisitScheduleStatus)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {VISIT_STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium">
                Customer Requirements &amp; Notes (one point per line)
              </label>
              <Textarea
                rows={4}
                value={editNotesText}
                onChange={(e) => setEditNotesText(e.target.value)}
                placeholder="Enter structured bullet notes..."
              />
            </div>

            {editError && (
              <p className="rounded-lg bg-[var(--money-out-bg)] px-3 py-2 text-[var(--money-out-text)]">
                {editError}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditOpen(false)}
                disabled={savingEdit}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={savingEdit}>
                {savingEdit && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Confirmed Details
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={convertDialogOpen} onOpenChange={setConvertDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Convert Lead to Customer</DialogTitle>
            <DialogDescription>
              Historical lead attachments and internal voice notes stay
              preserved on this lead. Select any non-voice documents you want to
              also link to the new customer profile.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-[var(--border)] p-2.5">
              {shareableLeadDocs.map((doc) => {
                const checked = selectedLinkDocIds.includes(doc.id);
                return (
                  <label
                    key={doc.id}
                    className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-[var(--surface-subtle)]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSelectedLinkDocIds((prev) =>
                          e.target.checked
                            ? [...prev, doc.id]
                            : prev.filter((id) => id !== doc.id),
                        );
                      }}
                    />
                    <span className="truncate font-medium text-[var(--foreground)]">
                      {doc.title || doc.fileName}
                    </span>
                    <span className="ml-auto shrink-0 text-[10px] text-[var(--muted-foreground)]">
                      {doc.category}
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConvertDialogOpen(false)}
                disabled={converting}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={converting}
                onClick={() => void runConvert(selectedLinkDocIds)}
              >
                {converting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Convert &amp; Link Selected ({selectedLinkDocIds.length})
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
