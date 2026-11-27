"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  Loader2,
  MessageCircle,
  Phone,
  UserCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  addLeadActivityAction,
  convertLeadToPersonAction,
  updateLeadStageAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { formatCurrency } from "@/lib/format";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { LEAD_STAGES } from "@/lib/validation/business-constants";
import type {
  LeadActivityRecord,
  LeadRecord,
  LeadStage,
} from "@/types/workspace";

export function LeadDetailView({
  lead,
  activities,
}: {
  lead: LeadRecord;
  activities: LeadActivityRecord[];
}) {
  const router = useRouter();
  const [activityType, setActivityType] = React.useState<
    "note" | "call" | "meeting" | "follow_up" | "quotation"
  >("call");
  const [summary, setSummary] = React.useState("");
  const [savingAct, setSavingAct] = React.useState(false);
  const [converting, setConverting] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);

  const digits = (lead.mobile ?? "").replace(/\D+/g, "");
  const waHref = digits
    ? `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}`
    : null;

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

  async function handleConvert() {
    setConverting(true);
    setStatusMsg(null);
    const res = await convertLeadToPersonAction(lead.id, lead.workspaceId);
    setConverting(false);
    setStatusMsg(res.message ?? null);
    if (res.status !== "error") {
      invalidateModulesForDomain("lead");
      invalidateModulesForDomain("person");
    }
    router.refresh();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link
            href="/leads"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Leads & Follow-ups
          </Link>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              {lead.leadName}
            </h1>
            <Badge variant="outline">{lead.workspaceName}</Badge>
            <Badge variant="pink">{lead.stage.replace("_", " ")}</Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

      {statusMsg && (
        <div className="flex items-center gap-2 rounded-2xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3.5 py-2.5 text-xs text-[var(--money-in-text)]">
          <CheckCircle2 className="h-4 w-4 text-[var(--money-in-accent)]" />
          <span>{statusMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="border-b border-[var(--border)] bg-[#FBE4EF]/45 pb-3">
            <CardTitle className="text-[#6E2E4E]">Lead Details</CardTitle>
          </CardHeader>
          <CardContent className="pt-4 space-y-2.5 text-xs">
            <div className="flex justify-between">
              <span className="text-[var(--muted-foreground)]">Phone</span>
              <span className="font-medium tabular-nums text-[var(--foreground)]">
                {lead.mobile ?? "—"}
              </span>
            </div>
            {lead.email && (
              <div className="flex justify-between">
                <span className="text-[var(--muted-foreground)]">Email</span>
                <span className="truncate text-[var(--foreground)]">{lead.email}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-[var(--muted-foreground)]">Source</span>
              <span className="font-medium capitalize text-[var(--foreground)]">
                {lead.source.replace("_", " ")}
              </span>
            </div>
            {lead.interest && (
              <div className="flex justify-between gap-2">
                <span className="text-[var(--muted-foreground)]">Interest</span>
                <span className="text-right font-medium text-[var(--foreground)]">
                  {lead.interest}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-[var(--muted-foreground)]">Budget</span>
              <span className="font-semibold tabular-nums text-[var(--foreground)]">
                {lead.budget !== null ? formatCurrency(lead.budget) : "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--muted-foreground)]">Priority</span>
              <span className="font-medium capitalize text-[var(--foreground)]">{lead.priority}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--muted-foreground)]">Next Follow-up</span>
              <span className="tabular-nums text-[var(--foreground)]">
                {lead.nextFollowUpAt
                  ? new Date(lead.nextFollowUpAt).toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })
                  : "—"}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--muted-foreground)]">Location</span>
              <span className="text-[var(--foreground)]">{lead.location ?? "—"}</span>
            </div>
            <div className="pt-2 border-t border-[var(--border)]">
              <label className="mb-1 block text-[11px] font-medium text-[var(--foreground)]">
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
            {(lead.requirements || lead.notes) && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-2.5 text-[var(--foreground)]">
                {lead.requirements ?? lead.notes}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <CardTitle>Activity Timeline</CardTitle>
            <CardDescription>
              Calls, meetings, follow-ups, quotations, and status changes.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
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
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[var(--foreground)]">{a.summary}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

