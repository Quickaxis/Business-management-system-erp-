"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  CheckSquare,
  Loader2,
  Receipt,
  Sparkles,
  StickyNote,
  Target,
} from "lucide-react";
import { NewPaymentForm } from "@/components/money/new-payment-form";
import { QuickCaptureAiPayment } from "@/components/quick-capture/quick-capture-ai-payment";
import { QuickCaptureAiLead } from "@/components/quick-capture/quick-capture-ai-lead";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
  createNoteAction,
  createTaskAction,
  recordTransactionAction,
} from "@/lib/actions/business-actions";
import {
  PaymentSuccessReceiptScreen,
  type SavedProofDocRef,
} from "@/components/money/payment-success-receipt-screen";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { dispatchTransactionRecorded } from "@/lib/finance/receipt-status";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { SpeakToFillButton } from "@/components/ui/speak-to-fill-button";
import { cn } from "@/lib/utils";
import { mergeSpokenText } from "@/lib/mobile/voice-input";
import {
  hasChildOverlayAbove,
  isNativeActivityPending,
  pushOverlay,
} from "@/lib/mobile/overlay-stack";
import {
  LEAD_SOURCES,
  PAYMENT_METHODS,
  PERSON_ROLE_LABELS,
  PERSON_ROLES,
  TASK_PRIORITIES,
} from "@/lib/validation/business-constants";
import type {
  LeadSource,
  PaymentMethod,
  PersonRole,
  QuickCaptureRecordType,
  TaskPriority,
  TransactionRecord,
} from "@/types/workspace";

const PRIMARY_TABS: {
  id: QuickCaptureRecordType;
  label: string;
  icon: typeof StickyNote;
  activeClass: string;
}[] = [
  {
    id: "money_out",
    label: "Payment",
    icon: Sparkles,
    activeClass:
      "border-[var(--primary)]/40 bg-[var(--primary)]/12 text-[var(--primary)]",
  },
  {
    id: "expense",
    label: "Expense",
    icon: Receipt,
    activeClass: "border-[#F4C39B] bg-[#FDEEE1] text-[#7D471F]",
  },
  {
    id: "lead",
    label: "Lead",
    icon: Target,
    activeClass: "border-[#F1B6D2] bg-[#FCEBF3] text-[#6E2E4E]",
  },
  {
    id: "task",
    label: "Task",
    icon: CheckSquare,
    activeClass:
      "border-[var(--receivable-border)] bg-[var(--receivable-bg)] text-[var(--receivable-text)]",
  },
  {
    id: "note",
    label: "Note",
    icon: StickyNote,
    activeClass:
      "border-[var(--payable-border)] bg-[var(--payable-bg)] text-[var(--payable-text)]",
  },
];

export function QuickCaptureDialog() {
  const router = useRouter();
  const {
    workspaces,
    activeWorkspace,
    r2Configured,
    isQuickCaptureOpen,
    closeQuickCapture,
    quickCaptureType,
    setQuickCaptureType,
  } = useWorkspace();

  const defaultWorkspaceId = resolveDefaultDestinationWorkspaceId(
    workspaces,
    activeWorkspace,
  );

  const [workspaceOverride, setWorkspaceOverride] = React.useState<
    string | null
  >(null);
  const targetWorkspaceId = workspaceOverride ?? defaultWorkspaceId;

  // Quick people & projects cache for selected workspace
  const [peopleOptions, setPeopleOptions] = React.useState<
    { id: string; fullName: string; mobile: string | null }[]
  >([]);
  const [projectOptions, setProjectOptions] = React.useState<ProjectOption[]>(
    [],
  );
  const [loadedProjectsWorkspaceId, setLoadedProjectsWorkspaceId] =
    React.useState<string | null>(null);
  const loadingProjects =
    Boolean(targetWorkspaceId) &&
    loadedProjectsWorkspaceId !== targetWorkspaceId;
  const [projectId, setProjectId] = React.useState("");

  // Money In / Money Out / Expense fields
  const [personId, setPersonId] = React.useState("");
  const [inlineNewPerson, setInlineNewPerson] = React.useState(false);
  const [newPersonName, setNewPersonName] = React.useState("");
  const [newPersonMobile, setNewPersonMobile] = React.useState("");
  const [newPersonRole, setNewPersonRole] =
    React.useState<PersonRole>("vendor");
  const [amount, setAmount] = React.useState("");
  const [purpose, setPurpose] = React.useState("");
  const [paymentMethod, setPaymentMethod] =
    React.useState<PaymentMethod>("upi");
  const [txDate, setTxDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [referenceNumber, setReferenceNumber] = React.useState("");
  const [proofFile, setProofFile] = React.useState<File | null>(null);

  // Lead fields
  const [leadName, setLeadName] = React.useState("");
  const [leadPhone, setLeadPhone] = React.useState("");
  const [leadSource, setLeadSource] = React.useState<LeadSource>("phone");
  const [leadInterest, setLeadInterest] = React.useState("");
  const [leadBudget, setLeadBudget] = React.useState("");
  const [leadFollowUp, setLeadFollowUp] = React.useState("");

  // Task fields
  const [taskTitle, setTaskTitle] = React.useState("");
  const [taskDue, setTaskDue] = React.useState("");
  const [taskPriority, setTaskPriority] =
    React.useState<TaskPriority>("medium");
  const [taskNotes, setTaskNotes] = React.useState("");

  // Note fields
  const [noteTitle, setNoteTitle] = React.useState("");
  const [noteContent, setNoteContent] = React.useState("");

  const [saving, setSaving] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);
  const [completedPayment, setCompletedPayment] = React.useState<{
    transaction: TransactionRecord;
    pendingSync: boolean;
    proofFiles: File[];
    proofDocuments: SavedProofDocRef[];
  } | null>(null);
  const [paymentEntryMode, setPaymentEntryMode] = React.useState<
    "ai" | "manual"
  >("ai");
  const [leadEntryMode, setLeadEntryMode] = React.useState<"ai" | "manual">(
    "ai",
  );
  const isPaymentTab =
    quickCaptureType === "money_out" || quickCaptureType === "money_in";
  const showAiPaymentView = isPaymentTab && paymentEntryMode === "ai";
  const showAiLeadView = quickCaptureType === "lead" && leadEntryMode === "ai";

  const appendVoiceTextToActiveField = React.useCallback(
    (transcript: string) => {
      const clean = transcript.trim();
      if (!clean) return;
      const append = (prev: string) => mergeSpokenText(prev, clean);

      if (
        quickCaptureType === "money_out" ||
        quickCaptureType === "money_in" ||
        quickCaptureType === "expense"
      ) {
        setPurpose(append);
      } else if (quickCaptureType === "lead") {
        if (!leadName.trim()) {
          setLeadName(clean);
        } else {
          setLeadInterest(append);
        }
      } else if (quickCaptureType === "task") {
        setTaskTitle(append);
      } else {
        setNoteContent(append);
      }
    },
    [quickCaptureType, leadName],
  );

  React.useEffect(() => {
    if (!isQuickCaptureOpen || !targetWorkspaceId) {
      return;
    }
    let cancelled = false;
    fetch(
      `/api/people/quick-list?workspaceId=${encodeURIComponent(
        targetWorkspaceId,
      )}`,
    )
      .then((r) => (r.ok ? r.json() : { people: [] }))
      .then((d) => {
        if (!cancelled) setPeopleOptions(d.people ?? []);
      })
      .catch(() => {
        if (!cancelled) setPeopleOptions([]);
      });
    fetch(
      `/api/workspace/entity-options?includeTransactions=0&workspaceIds=${encodeURIComponent(
        targetWorkspaceId,
      )}`,
    )
      .then((r) => (r.ok ? r.json() : { projects: [] }))
      .then((d) => {
        if (!cancelled) {
          setProjectOptions(d.projects ?? []);
          setLoadedProjectsWorkspaceId(targetWorkspaceId);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProjectOptions([]);
          setLoadedProjectsWorkspaceId(targetWorkspaceId);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isQuickCaptureOpen, targetWorkspaceId]);

  function resetFields() {
    setPersonId("");
    setProjectId("");
    setInlineNewPerson(false);
    setNewPersonName("");
    setNewPersonMobile("");
    setAmount("");
    setPurpose("");
    setReferenceNumber("");
    setProofFile(null);
    setLeadName("");
    setLeadPhone("");
    setLeadInterest("");
    setLeadBudget("");
    setLeadFollowUp("");
    setTaskTitle("");
    setTaskDue("");
    setTaskNotes("");
    setNoteTitle("");
    setNoteContent("");
    setErrorMsg(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;

    if (!targetWorkspaceId) {
      setErrorMsg(
        "Select a specific company or Personal workspace before saving.",
      );
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    let res: { status: string; message?: string; data?: unknown } = {
      status: "error",
    };

    if (
      quickCaptureType === "money_out" ||
      quickCaptureType === "money_in" ||
      quickCaptureType === "expense"
    ) {
      const txRes = await recordTransactionAction({
        workspaceId: targetWorkspaceId,
        direction: quickCaptureType === "money_in" ? "in" : "out",
        amount: Number(amount),
        transactionDate: txDate,
        purpose,
        category:
          quickCaptureType === "expense"
            ? "Office & Admin"
            : quickCaptureType === "money_in"
              ? "Customer Payment"
              : "Vendor Payment",
        paymentMethod,
        referenceNumber,
        status:
          proofFile && r2Configured ? "proof_attached" : "recorded",
        personId: inlineNewPerson ? "" : personId,
        newPersonName: inlineNewPerson ? newPersonName : "",
        newPersonMobile: inlineNewPerson ? newPersonMobile : "",
        newPersonRole,
        projectId: projectId || undefined,
      });

      res = txRes;
      if (txRes.status === "success" && txRes.data?.pendingApproval) {
        invalidateModulesForDomain("approval");
        window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
      } else if (txRes.status === "success" && txRes.data?.id) {
        const isOfflineQueued = Boolean(
          (txRes.data as { queuedOffline?: boolean }).queuedOffline,
        );
        const uploadedDocs: SavedProofDocRef[] = [];
        let proofUploadErr: string | null = null;

        if (!isOfflineQueued && proofFile && r2Configured) {
          const uploadResult = await uploadDocumentToR2Client({
            workspaceId: targetWorkspaceId,
            category: "payment_proofs",
            title: `Proof: ${purpose}`,
            file: proofFile,
            personId: inlineNewPerson ? null : personId || null,
            transactionId: txRes.data.id,
          });
          if (uploadResult.ok && uploadResult.documentId) {
            uploadedDocs.push({
              id: uploadResult.documentId,
              fileName: proofFile.name,
              title: `Proof: ${purpose}`,
              mimeType: proofFile.type || null,
            });
          } else if (!uploadResult.ok) {
            proofUploadErr = uploadResult.error ?? "Proof upload failed.";
          }
        }

        const ws = workspaces.find((w) => w.id === targetWorkspaceId);
        const matchedPerson = peopleOptions.find((p) => p.id === personId);
        const savedRecord: TransactionRecord = {
          id: txRes.data.id,
          workspaceId: targetWorkspaceId,
          workspaceName: ws?.name ?? "Workspace",
          workspaceKind: ws?.kind === "personal" ? "personal" : "company",
          personId: inlineNewPerson ? null : personId || null,
          personName: inlineNewPerson
            ? newPersonName.trim() || null
            : matchedPerson?.fullName ?? null,
          projectId: projectId || null,
          projectName:
            projectOptions.find((p) => p.id === projectId)?.name ?? null,
          propertyId: null,
          propertyName: null,
          obligationId: null,
          direction: quickCaptureType === "money_in" ? "in" : "out",
          amount: Number(amount),
          currency: "INR",
          transactionDate: new Date(txDate).toISOString(),
          purpose: purpose.trim(),
          category:
            quickCaptureType === "expense"
              ? "Office & Admin"
              : quickCaptureType === "money_in"
                ? "Customer Payment"
                : "Vendor Payment",
          paymentMethod,
          referenceNumber: referenceNumber.trim() || null,
          status: isOfflineQueued
            ? "pending"
            : uploadedDocs.length > 0
              ? "proof_attached"
              : "recorded",
          notes: null,
          createdAt: new Date().toISOString(),
        };

        dispatchTransactionRecorded(savedRecord);
        invalidateModulesForDomain("transaction");
        if (inlineNewPerson) invalidateModulesForDomain("person");
        window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
        let handledByActiveView = false;
        if (typeof window !== "undefined") {
          const event = new CustomEvent("business-os:record-mutated", {
            cancelable: true,
            detail: { type: "transaction", workspaceId: targetWorkspaceId },
          });
          handledByActiveView = !window.dispatchEvent(event);
        }
        if (!handledByActiveView) {
          router.refresh();
        }

        if (proofUploadErr) {
          setErrorMsg(
            `Payment saved, but proof upload failed (${proofUploadErr}). You can retry from the transaction detail view.`,
          );
        }

        setSaving(false);
        setCompletedPayment({
          transaction: savedRecord,
          pendingSync: isOfflineQueued,
          proofFiles: proofFile ? [proofFile] : [],
          proofDocuments: uploadedDocs,
        });
        resetFields();
        return;
      }
    } else if (quickCaptureType === "lead") {
      res = await createLeadAction({
        workspaceId: targetWorkspaceId,
        leadName,
        mobile: leadPhone,
        source: leadSource,
        interest: leadInterest,
        budget: leadBudget ? Number(leadBudget) : undefined,
        nextFollowUpAt: leadFollowUp,
        projectId: projectId || undefined,
        priority: "warm",
        stage: "new",
      });
    } else if (quickCaptureType === "task") {
      res = await createTaskAction({
        workspaceId: targetWorkspaceId,
        title: taskTitle,
        dueAt: taskDue,
        priority: taskPriority,
        description: taskNotes,
      });
    } else {
      res = await createNoteAction({
        workspaceId: targetWorkspaceId,
        title: noteTitle,
        content: noteContent,
      });
    }

    setSaving(false);

    if (res.status === "error") {
      setErrorMsg(res.message ?? "Unable to save record.");
      return;
    }

    setSuccessMsg(res.message ?? "Saved.");
    resetFields();
    const mappedMutationType =
      quickCaptureType === "money_out" ||
        quickCaptureType === "money_in" ||
        quickCaptureType === "expense"
        ? "transaction"
        : quickCaptureType;
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    let handledByActiveView = false;
    if (typeof window !== "undefined") {
      const event = new CustomEvent("business-os:record-mutated", {
        cancelable: true,
        detail: { type: mappedMutationType, workspaceId: targetWorkspaceId },
      });
      handledByActiveView = !window.dispatchEvent(event);
    }
    if (!handledByActiveView) {
      router.refresh();
    }
  }

  const handleDialogClose = React.useCallback(() => {
    setWorkspaceOverride(null);
    setPaymentEntryMode("ai");
    setCompletedPayment(null);
    setErrorMsg(null);
    setSuccessMsg(null);
    closeQuickCapture();
  }, [closeQuickCapture]);

  React.useEffect(() => {
    if (!isQuickCaptureOpen) return;
    return pushOverlay("quick-capture-dialog", handleDialogClose, "Quick Capture");
  }, [isQuickCaptureOpen, handleDialogClose]);

  return (
    <Dialog
      open={isQuickCaptureOpen}
      onOpenChange={(open) => {
        if (!open) {
          if (
            isNativeActivityPending() ||
            hasChildOverlayAbove("quick-capture-dialog")
          ) {
            return;
          }
          handleDialogClose();
        }
      }}
    >
      <DialogContent
        overlayId="quick-capture-dialog"
        className="w-[min(calc(100vw-24px),36rem)] max-h-[88dvh] overflow-y-auto overflow-x-hidden"
      >
        <DialogHeader className="pb-2 pr-10">
          <DialogTitle>Quick Capture</DialogTitle>
          <DialogDescription>
            {showAiPaymentView
              ? "Upload a payment screenshot or switch to Expense, Lead, Task, or Note."
              : "Record a payment, expense, lead, task, or note directly to your workspace."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 px-4 pb-5 sm:px-5">
          {completedPayment ? (
            <PaymentSuccessReceiptScreen
              transaction={completedPayment.transaction}
              pendingSync={completedPayment.pendingSync}
              proofFiles={completedPayment.proofFiles}
              proofDocuments={completedPayment.proofDocuments}
              onAddAnother={() => {
                setCompletedPayment(null);
                setErrorMsg(null);
                setSuccessMsg(null);
                resetFields();
                if (isPaymentTab) {
                  setPaymentEntryMode("manual");
                }
              }}
              onViewTransaction={() => {
                const txId = completedPayment.transaction.id;
                setCompletedPayment(null);
                closeQuickCapture();
                router.push(`/money/${txId}`);
              }}
              onDone={() => {
                setCompletedPayment(null);
                closeQuickCapture();
              }}
            />
          ) : (
            <>
          {/* Type Tabs */}
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {PRIMARY_TABS.map((type) => {
              const Icon = type.icon;
              const selected =
                type.id === "money_out"
                  ? isPaymentTab
                  : type.id === quickCaptureType;
              return (
                <button
                  key={type.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setQuickCaptureType(type.id);
                    if (type.id === "money_out") setPaymentEntryMode("ai");
                    setErrorMsg(null);
                    setSuccessMsg(null);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-[10px] border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer sm:gap-1.5 sm:px-3 sm:text-xs",
                    selected
                      ? type.activeClass
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]",
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} />
                  {type.label}
                </button>
              );
            })}
          </div>

          {/* Destination Workspace Selector (Preserves active selected workspace) */}
          <WorkspaceDestinationField
            id="qc-workspace"
            value={targetWorkspaceId}
            onChange={(id) => {
              setWorkspaceOverride(id);
              setPersonId("");
              setProjectId((prev) =>
                resolveProjectSelectionOnWorkspaceChange(
                  projectOptions,
                  id,
                  prev,
                ),
              );
              setPeopleOptions([]);
            }}
          />

          {/* Primary AI Screenshot Payment Experience */}
          {showAiPaymentView ? (
            <QuickCaptureAiPayment
              workspaceId={targetWorkspaceId}
              workspaces={workspaces}
              r2Configured={r2Configured}
              peopleOptions={peopleOptions}
              onSwitchToManual={() => setPaymentEntryMode("manual")}
              onTransactionCreated={(wsId) => {
                window.dispatchEvent(
                  new CustomEvent("business-os:notifications-updated"),
                );
                const event = new CustomEvent("business-os:record-mutated", {
                  cancelable: true,
                  detail: { type: "transaction", workspaceId: wsId },
                });
                if (window.dispatchEvent(event)) {
                  router.refresh();
                }
              }}
              onClose={closeQuickCapture}
            />
          ) : showAiLeadView ? (
            <QuickCaptureAiLead
              workspaceId={targetWorkspaceId}
              onSwitchToManual={() => setLeadEntryMode("manual")}
              onLeadQueued={(wsId) => {
                invalidateModulesForDomain("lead");
                const event = new CustomEvent("business-os:record-mutated", {
                  cancelable: true,
                  detail: { type: "lead", workspaceId: wsId },
                });
                if (window.dispatchEvent(event)) {
                  router.refresh();
                }
              }}
              onClose={closeQuickCapture}
            />
          ) : isPaymentTab && paymentEntryMode === "manual" ? (
            <div className="space-y-2">
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setPaymentEntryMode("ai")}
                  className="text-xs font-medium text-[var(--primary)] hover:underline cursor-pointer"
                >
                  ← Back to Screenshot Scan
                </button>
              </div>
              <div className="-mx-2 sm:-mx-3 rounded-2xl border border-[#e6dfd3] bg-[#faf7f2] overflow-hidden">
                <NewPaymentForm
                  initialDirection={
                    quickCaptureType === "money_in" ? "in" : "out"
                  }
                  workspaces={workspaces}
                  activeWorkspace={
                    workspaces.find((w) => w.id === targetWorkspaceId) ??
                    activeWorkspace
                  }
                  r2Configured={r2Configured}
                  people={peopleOptions.map((p) => ({
                    id: p.id,
                    workspaceId: targetWorkspaceId,
                    fullName: p.fullName,
                    mobile: p.mobile ?? null,
                    associatedWorkspaceIds: [targetWorkspaceId],
                  }))}
                  projects={projectOptions.map((p) => ({
                    id: p.id,
                    workspaceId: targetWorkspaceId,
                    name: p.name,
                  }))}
                  onClose={closeQuickCapture}
                  showHeader={false}
                />
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">

          {/* Money Out / Money In / Expense Fields */}
          {(quickCaptureType === "money_out" ||
            quickCaptureType === "money_in" ||
            quickCaptureType === "expense") && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Amount (₹) *
                    </label>
                    <Input
                      type="number"
                      min="1"
                      step="0.01"
                      required
                      autoFocus
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder="Enter amount"
                      className="tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Date *
                    </label>
                    <Input
                      type="date"
                      required
                      value={txDate}
                      onChange={(e) => setTxDate(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Purpose *
                  </label>
                  <Input
                    required
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value)}
                    placeholder="Enter purpose or description"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <label className="text-xs font-medium text-[var(--foreground)]">
                        {quickCaptureType === "money_in"
                          ? "Received from"
                          : "Person receiving money"}
                      </label>
                      <button
                        type="button"
                        onClick={() => setInlineNewPerson((v) => !v)}
                        className="text-[11px] font-medium text-[var(--net-text)] hover:underline cursor-pointer"
                      >
                        {inlineNewPerson ? "Choose existing" : "+ Quick add"}
                      </button>
                    </div>
                    {!inlineNewPerson ? (
                      <select
                        value={personId}
                        onChange={(e) => setPersonId(e.target.value)}
                        disabled={!targetWorkspaceId}
                        className={SELECT_CONTROL_CLASS}
                      >
                        <option value="">
                          {targetWorkspaceId
                            ? quickCaptureType === "money_in"
                              ? "General receipt — no contact"
                              : "General expense — no contact"
                            : "Select workspace first"}
                        </option>
                        {peopleOptions.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.fullName}
                            {p.mobile ? ` · ${p.mobile}` : ""}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="space-y-2">
                        <Input
                          placeholder="Person name *"
                          required
                          value={newPersonName}
                          onChange={(e) => setNewPersonName(e.target.value)}
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            placeholder="Mobile"
                            value={newPersonMobile}
                            onChange={(e) => setNewPersonMobile(e.target.value)}
                          />
                          <select
                            value={newPersonRole}
                            onChange={(e) =>
                              setNewPersonRole(e.target.value as PersonRole)
                            }
                            className={SELECT_CONTROL_CLASS}
                          >
                            {PERSON_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {PERSON_ROLE_LABELS[r]}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Payment method
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) =>
                        setPaymentMethod(e.target.value as PaymentMethod)
                      }
                      className={SELECT_CONTROL_CLASS}
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {m.replace("_", " ").toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      UPI / Bank Reference (optional)
                    </label>
                    <Input
                      value={referenceNumber}
                      onChange={(e) => setReferenceNumber(e.target.value)}
                      placeholder="Enter transaction reference"
                    />
                  </div>
                  {r2Configured && (
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Attach Proof (optional)
                      </label>
                      <input
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,.webp,.heic"
                        onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
                        className="block w-full text-xs text-[var(--muted-foreground)] file:mr-2 file:rounded-[10px] file:border file:border-[var(--border)] file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-[var(--foreground)]"
                      />
                    </div>
                  )}
                </div>

                <ProjectSelectorField
                  id="qc-tx-project"
                  label="Related Project (optional)"
                  workspaceId={targetWorkspaceId}
                  workspaces={workspaces}
                  projects={projectOptions}
                  value={projectId}
                  onChange={setProjectId}
                  loading={loadingProjects}
                  onProjectCreated={(created) =>
                    setProjectOptions((prev) => [
                      created,
                      ...prev.filter((p) => p.id !== created.id),
                    ])
                  }
                />
              </div>
            )}

          {/* Lead Fields */}
          {quickCaptureType === "lead" && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Name *
                  </label>
                  <Input
                    required
                    autoFocus
                    value={leadName}
                    onChange={(e) => setLeadName(e.target.value)}
                    placeholder="Enter lead name"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Phone
                  </label>
                  <Input
                    value={leadPhone}
                    onChange={(e) => setLeadPhone(e.target.value)}
                    placeholder="Enter mobile number"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Source
                  </label>
                  <select
                    value={leadSource}
                    onChange={(e) =>
                      setLeadSource(e.target.value as LeadSource)
                    }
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
                    Budget (₹)
                  </label>
                  <Input
                    type="number"
                    min="0"
                    value={leadBudget}
                    onChange={(e) => setLeadBudget(e.target.value)}
                    placeholder="Optional"
                  />
                </div>
              </div>

              <ProjectSelectorField
                id="qc-lead-project"
                label="Related Project (optional)"
                workspaceId={targetWorkspaceId}
                workspaces={workspaces}
                projects={projectOptions}
                value={projectId}
                onChange={setProjectId}
                loading={loadingProjects}
                onProjectCreated={(created) =>
                  setProjectOptions((prev) => [
                    created,
                    ...prev.filter((p) => p.id !== created.id),
                  ])
                }
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Interest / Requirement
                  </label>
                  <Input
                    value={leadInterest}
                    onChange={(e) => setLeadInterest(e.target.value)}
                    placeholder="Property, product, or service"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Follow-up Date
                  </label>
                  <Input
                    type="datetime-local"
                    value={leadFollowUp}
                    onChange={(e) => setLeadFollowUp(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Task Fields */}
          {quickCaptureType === "task" && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Task Title *
                </label>
                <Input
                  required
                  autoFocus
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                  placeholder="Enter task title"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Deadline
                  </label>
                  <Input
                    type="datetime-local"
                    value={taskDue}
                    onChange={(e) => setTaskDue(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Priority
                  </label>
                  <select
                    value={taskPriority}
                    onChange={(e) =>
                      setTaskPriority(e.target.value as TaskPriority)
                    }
                    className={SELECT_CONTROL_CLASS}
                  >
                    {TASK_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Notes
                </label>
                <Textarea
                  rows={2}
                  value={taskNotes}
                  onChange={(e) => setTaskNotes(e.target.value)}
                  placeholder="Optional details"
                />
              </div>
            </div>
          )}

          {/* Note Fields */}
          {quickCaptureType === "note" && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Title (optional)
                </label>
                <Input
                  autoFocus
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="Note title"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Note Content *
                </label>
                <Textarea
                  rows={4}
                  required
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="Write your note..."
                />
              </div>
            </div>
          )}

          <SpeakToFillButton
            key={quickCaptureType}
            onTranscript={appendVoiceTextToActiveField}
            prompt="Speak to fill Quick Capture"
            targetFieldLabel={
              quickCaptureType === "note"
                ? "Note Content"
                : quickCaptureType === "task"
                  ? "Task Title"
                  : quickCaptureType === "lead"
                    ? leadName.trim()
                      ? "Interest"
                      : "Lead Name"
                    : "Purpose"
            }
            editableValue={
              quickCaptureType === "note" ? noteContent : undefined
            }
            onEditableChange={
              quickCaptureType === "note" ? setNoteContent : undefined
            }
          />

          {errorMsg && (
            <p className="rounded-lg border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
              {errorMsg}
            </p>
          )}

          {successMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]">
              <CheckCircle2 className="h-4 w-4 text-[var(--money-in-accent)]" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={closeQuickCapture}
            >
              Close
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {quickCaptureType === "money_out" ||
                quickCaptureType === "money_in" ||
                quickCaptureType === "expense"
                ? "Record"
                : "Save"}
            </Button>
          </div>
        </form>
          )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
