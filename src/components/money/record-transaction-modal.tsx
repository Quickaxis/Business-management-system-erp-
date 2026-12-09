"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Loader2,
  Plus,
  UserPlus,
  X,
} from "lucide-react";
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
  createWorkspaceCategoryAction,
  recordTransactionAction,
} from "@/lib/actions/business-actions";
import { getSafeClientActionError } from "@/lib/actions/action-error-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { toPaise } from "@/lib/finance/financial-rules";
import { formatCurrency } from "@/lib/format";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";

const INPUT_CONTROL_CLASS =
  "h-9 w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none";
const TEXTAREA_CONTROL_CLASS =
  "w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none";
const PRIMARY_BUTTON_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-[12px] bg-[var(--primary)] px-4 text-xs font-semibold text-[var(--primary-foreground)] shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer";
const SECONDARY_BUTTON_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-4 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer";
import { cn } from "@/lib/utils";
import {
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
  PAYMENT_METHODS,
  PERSON_ROLE_LABELS,
  PERSON_ROLES,
} from "@/lib/validation/business-constants";
import type {
  ObligationRecord,
  PaymentMethod,
  PersonRole,
  PersonUpiRecord,
  TransactionRecord,
  Workspace,
  WorkspaceCustomCategory,
} from "@/types/workspace";

type RecipientMode = "existing" | "new" | "general";

const METHOD_LABELS: Record<PaymentMethod, string> = {
  upi: "UPI",
  bank_transfer: "Bank Transfer",
  cash: "Cash",
  cheque: "Cheque",
  card: "Card",
  other: "Other",
};

interface RecordTransactionModalProps {
  open: boolean;
  onClose: () => void;
  initialDirection: "in" | "out";
  prefillObligation?: ObligationRecord | null;
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  r2Configured: boolean;
  people: {
    id: string;
    workspaceId: string;
    fullName: string;
    mobile: string | null;
    associatedWorkspaceIds: string[];
  }[];
  projects: { id: string; workspaceId: string; name: string }[];
  properties?: {
    id: string;
    workspaceId: string;
    name: string;
    projectId: string | null;
  }[];
  obligations: ObligationRecord[];
  upiAccounts?: PersonUpiRecord[];
  customCategoriesByWorkspace?: Record<string, WorkspaceCustomCategory[]>;
  onCategoryCreated?: (category: WorkspaceCustomCategory) => void;
  onSaved?: (tx: TransactionRecord) => void;
}

export function RecordTransactionModal({
  open,
  onClose,
  initialDirection,
  prefillObligation = null,
  workspaces,
  activeWorkspace,
  r2Configured,
  people,
  projects,
  properties = [],
  obligations,
  customCategoriesByWorkspace = {},
  onCategoryCreated,
  onSaved,
}: RecordTransactionModalProps) {
  const [direction, setDirection] = React.useState<"in" | "out">(initialDirection);
  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState(
    () =>
      prefillObligation?.workspaceId ??
      resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
  );
  const [recipientMode, setRecipientMode] = React.useState<RecipientMode>(
    () => (prefillObligation && !prefillObligation.personId ? "general" : "existing"),
  );
  const [personSearch, setPersonSearch] = React.useState("");
  const [personId, setPersonId] = React.useState(
    () => prefillObligation?.personId ?? "",
  );
  const [newPersonName, setNewPersonName] = React.useState("");
  const [newPersonMobile, setNewPersonMobile] = React.useState("");
  const [newPersonRole, setNewPersonRole] = React.useState<PersonRole | "">("");

  const [amount, setAmount] = React.useState(
    () => (prefillObligation ? String(prefillObligation.remainingAmount) : ""),
  );
  const [txDate, setTxDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [purpose, setPurpose] = React.useState(
    () => (prefillObligation ? `Settlement: ${prefillObligation.title}` : ""),
  );
  const [category, setCategory] = React.useState(
    () => (initialDirection === "in" ? "Customer Payment" : "Vendor Payment"),
  );
  const [projectId, setProjectId] = React.useState(
    () => prefillObligation?.projectId ?? "",
  );
  const [propertyId, setPropertyId] = React.useState("");
  const [obligationId, setObligationId] = React.useState(
    () => prefillObligation?.id ?? "",
  );
  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethod>("upi");

  const [referenceNumber, setReferenceNumber] = React.useState("");
  const [statusChoice, setStatusChoice] = React.useState<"recorded" | "pending">(
    "recorded",
  );
  const [notes, setNotes] = React.useState("");
  const [proofFiles, setProofFiles] = React.useState<File[]>([]);
  const [savedTxWithoutProof, setSavedTxWithoutProof] =
    React.useState<TransactionRecord | null>(null);
  const [submittedApproval, setSubmittedApproval] = React.useState<{
    requestId?: string;
    requestNumber?: string;
    message: string;
  } | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [showAddCategory, setShowAddCategory] = React.useState(false);
  const [newCategoryName, setNewCategoryName] = React.useState("");
  const [addingCategory, setAddingCategory] = React.useState(false);
  const [localAddedCategories, setLocalAddedCategories] = React.useState<
    WorkspaceCustomCategory[]
  >([]);

  const workspacePeople = React.useMemo(() => {
    if (!targetWorkspaceId) return [];
    const q = personSearch.trim().toLowerCase();
    return people.filter((p) => {
      const inWs =
        p.workspaceId === targetWorkspaceId ||
        p.associatedWorkspaceIds.includes(targetWorkspaceId);
      if (!inWs) return false;
      if (!q) return true;
      return (
        p.fullName.toLowerCase().includes(q) ||
        (p.mobile ?? "").toLowerCase().includes(q)
      );
    });
  }, [people, targetWorkspaceId, personSearch]);

  const [localProjects, setLocalProjects] = React.useState<ProjectOption[]>([]);
  const allProjects = React.useMemo(() => {
    const map = new Map<string, ProjectOption>();
    for (const p of projects) map.set(p.id, p);
    for (const p of localProjects) map.set(p.id, p);
    return Array.from(map.values());
  }, [projects, localProjects]);

  const workspaceOpenObligations = React.useMemo(
    () =>
      obligations.filter(
        (o) =>
          o.workspaceId === targetWorkspaceId &&
          o.status !== "settled" &&
          o.status !== "cancelled" &&
          o.direction === (direction === "in" ? "receivable" : "payable"),
      ),
    [obligations, targetWorkspaceId, direction],
  );

  const selectedObligation = React.useMemo(
    () => workspaceOpenObligations.find((o) => o.id === obligationId) ?? null,
    [workspaceOpenObligations, obligationId],
  );

  const workspaceCustomCategories = React.useMemo(() => {
    if (!targetWorkspaceId) return [];
    const base = customCategoriesByWorkspace[targetWorkspaceId] ?? [];
    const merged = [
      ...localAddedCategories.filter((c) => c.workspaceId === targetWorkspaceId),
      ...base,
    ];
    const seen = new Set<string>();
    return merged.filter((c) => {
      if (c.direction !== direction || c.archived) return false;
      const key = c.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [
    customCategoriesByWorkspace,
    localAddedCategories,
    targetWorkspaceId,
    direction,
  ]);

  if (!open) return null;

  const categoryGroups =
    direction === "out" ? MONEY_OUT_CATEGORY_GROUPS : MONEY_IN_CATEGORY_GROUPS;
  const selectedWorkspace = workspaces.find((w) => w.id === targetWorkspaceId);
  const selectedPerson = people.find((p) => p.id === personId);

  async function handleQuickAddCategory() {
    if (addingCategory || !targetWorkspaceId || !newCategoryName.trim()) return;
    setAddingCategory(true);
    setError(null);
    const res = await createWorkspaceCategoryAction({
      workspaceId: targetWorkspaceId,
      direction,
      name: newCategoryName,
    });
    setAddingCategory(false);
    if (res.status === "error" || !res.data) {
      setError(res.message ?? "Unable to save category.");
      return;
    }
    setLocalAddedCategories((prev) => [res.data!, ...prev]);
    setCategory(res.data.name);
    setNewCategoryName("");
    setShowAddCategory(false);
    invalidateModulesForDomain("category");
    onCategoryCreated?.(res.data);
  }
  const recipientLabel =
    recipientMode === "general"
      ? direction === "out"
        ? "General expense (no contact)"
        : "General receipt (no contact)"
      : recipientMode === "new"
        ? newPersonName.trim() || "New contact"
        : selectedPerson?.fullName || "No contact selected";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (!targetWorkspaceId) {
      setError("Select a company or Personal workspace before recording.");
      return;
    }

    const trimmedAmount = amount.trim();
    if (!trimmedAmount || !/^\d+(\.\d{1,2})?$/.test(trimmedAmount)) {
      setError("Enter a valid amount with up to 2 decimal places.");
      return;
    }

    const amountPaise = toPaise(trimmedAmount);
    if (amountPaise <= 0) {
      setError("Amount must be greater than ₹0.");
      return;
    }

    if (
      selectedObligation &&
      statusChoice === "recorded" &&
      amountPaise > toPaise(selectedObligation.remainingAmount)
    ) {
      setError(
        `Amount exceeds remaining balance (${formatCurrency(selectedObligation.remainingAmount)}).`,
      );
      return;
    }

    if (recipientMode === "existing" && !personId) {
      setError(
        `Select a contact or choose "${direction === "out" ? "General expense" : "General receipt"}".`,
      );
      return;
    }

    if (recipientMode === "new" && newPersonName.trim().length < 2) {
      setError("Enter the new contact's full name (at least 2 characters).");
      return;
    }

    setSaving(true);

    const trimmedNotes = notes.trim();
    const resolvedCategory =
      category.trim() ||
      (direction === "in" ? "Customer Payment" : "Vendor Payment");

    let res: Awaited<ReturnType<typeof recordTransactionAction>>;
    try {
      res = await recordTransactionAction({
        workspaceId: targetWorkspaceId,
        direction,
        amount: Number(trimmedAmount),
        transactionDate: txDate,
        purpose: purpose.trim(),
        category: resolvedCategory,
        paymentMethod,
        referenceNumber: referenceNumber.trim() || undefined,
        status: statusChoice,
        notes: trimmedNotes || undefined,
        personId: recipientMode === "existing" ? personId || undefined : undefined,
        newPersonName:
          recipientMode === "new" ? newPersonName.trim() || undefined : undefined,
        newPersonMobile:
          recipientMode === "new" ? newPersonMobile.trim() || undefined : undefined,
        newPersonRole:
          recipientMode === "new" && newPersonRole ? newPersonRole : undefined,
        projectId: projectId || undefined,
        propertyId: propertyId || undefined,
        obligationId: obligationId || undefined,
      });
    } catch (err) {
      setSaving(false);
      const safe = getSafeClientActionError(err, "Unable to save transaction.");
      setError(safe.message);
      return;
    }

    if (res.status === "error" || !res.data) {
      setSaving(false);
      setError(res.message ?? "Unable to save transaction.");
      return;
    }

    if (res.data.pendingApproval) {
      invalidateModulesForDomain("approval");
      window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
      setSaving(false);
      setSubmittedApproval({
        requestId: res.data.approvalRequestId,
        requestNumber: res.data.requestNumber,
        message:
          res.message ??
          "Submitted for maker-checker approval before affecting ledger balances.",
      });
      return;
    }

    if (saving || savedTxWithoutProof) return;
    const savedRecord: TransactionRecord = {
      id: res.data.id,
      workspaceId: targetWorkspaceId,
      workspaceName: selectedWorkspace?.name ?? "Workspace",
      workspaceKind:
        selectedWorkspace?.kind === "personal" ? "personal" : "company",
      personId:
        res.data.personId ??
        (recipientMode === "existing" ? personId || null : null),
      personName:
        recipientMode === "existing"
          ? selectedPerson?.fullName ?? null
          : recipientMode === "new"
            ? newPersonName.trim() || null
            : null,
      projectId: projectId || null,
      projectName: allProjects.find((p) => p.id === projectId)?.name ?? null,
      propertyId: propertyId || null,
      propertyName: properties.find((p) => p.id === propertyId)?.name ?? null,
      obligationId: obligationId || null,
      direction,
      amount: Number(trimmedAmount),
      currency: "INR",
      transactionDate: new Date(txDate).toISOString(),
      purpose: purpose.trim(),
      category: resolvedCategory,
      paymentMethod,
      referenceNumber: referenceNumber.trim() || null,
      status: statusChoice,
      notes: trimmedNotes || null,
      createdAt: new Date().toISOString(),
    };

    const uploadErrors: string[] = [];
    let uploadedCount = 0;
    if (proofFiles.length > 0 && r2Configured) {
      for (const file of proofFiles) {
        const uploadRes = await uploadDocumentToR2Client({
          file,
          workspaceId: targetWorkspaceId,
          category: "payment_proofs",
          title: `Proof: ${purpose}`,
          transactionId: res.data.id,
          personId: savedRecord.personId,
          projectId: projectId || null,
          propertyId: propertyId || null,
        });
        if (uploadRes.ok) {
          uploadedCount += 1;
        } else {
          uploadErrors.push(`${file.name}: ${uploadRes.error}`);
        }
      }
      if (uploadedCount > 0) {
        savedRecord.status = "proof_attached";
      }
    }

    if (selectedWorkspace) {
      onSaved?.(savedRecord);
    }

    invalidateModulesForDomain("transaction");
    if (recipientMode === "new") {
      invalidateModulesForDomain("person");
    }
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));

    if (uploadErrors.length > 0) {
      setSavedTxWithoutProof(savedRecord);
      setSaving(false);
      setError(
        `Transaction saved to ledger, but ${uploadErrors.length} proof file(s) failed to upload (${uploadErrors[0]}). You can retry from the transaction detail view.`,
      );
      return;
    }

    setSaving(false);
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--primary)]/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="record-tx-title"
    >
      <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[22px] border border-[var(--border)] bg-[var(--surface)] shadow-[0_24px_60px_rgba(30,38,49,0.28)] sm:max-w-xl sm:rounded-[22px]">
        {/* Sticky Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div
              className={cn(
                "flex h-9 w-9 items-center justify-center rounded-[12px]",
                direction === "out"
                  ? "bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
                  : "bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
              )}
            >
              {direction === "out" ? (
                <ArrowUpRight className="h-4 w-4" />
              ) : (
                <ArrowDownLeft className="h-4 w-4" />
              )}
            </div>
            <div>
              <h2
                id="record-tx-title"
                className="text-base font-semibold text-[var(--foreground)]"
              >
                {direction === "out" ? "Record Money Out" : "Record Money In"}
              </h2>
              <p className="text-xs text-[var(--muted-foreground)]">
                {direction === "out"
                  ? "Payments made to vendors, contractors, staff, or expenses"
                  : "Receipts from customers, milestones, rent, or inflows"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {/* Direction Switcher */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setDirection("out");
                  setObligationId("");
                  setCategory("Vendor Payment");
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-[12px] border py-2 text-xs font-semibold transition-colors cursor-pointer",
                  direction === "out"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                Money Out
              </button>
              <button
                type="button"
                onClick={() => {
                  setDirection("in");
                  setObligationId("");
                  setCategory("Customer Payment");
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-[12px] border py-2 text-xs font-semibold transition-colors cursor-pointer",
                  direction === "in"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                <ArrowDownLeft className="h-3.5 w-3.5" />
                Money In
              </button>
            </div>

            {/* 1. Single Workspace Destination */}
            <WorkspaceDestinationField
              id="money-tx-workspace"
              label="Saving to Workspace *"
              value={targetWorkspaceId}
              onChange={(id) => {
                setTargetWorkspaceId(id);
                setPersonId("");
                setProjectId((prev) =>
                  resolveProjectSelectionOnWorkspaceChange(
                    allProjects,
                    id,
                    prev,
                  ),
                );
                setPropertyId("");
                setObligationId("");
              }}
            />

            {/* 2. Recipient / Payer */}
            <div className="space-y-2.5 rounded-[14px] border border-[var(--border)] bg-[var(--surface-subtle)]/70 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold text-[var(--foreground)]">
                  {direction === "out" ? "Paid To *" : "Received From *"}
                </label>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setRecipientMode("existing")}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer",
                      recipientMode === "existing"
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "bg-[var(--surface)] text-[var(--muted-foreground)] border border-[var(--border)]",
                    )}
                  >
                    Contact
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecipientMode("new")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer",
                      recipientMode === "new"
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "bg-[var(--surface)] text-[var(--muted-foreground)] border border-[var(--border)]",
                    )}
                  >
                    <UserPlus className="h-3 w-3" />
                    New
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRecipientMode("general");
                      setPersonId("");
                    }}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer",
                      recipientMode === "general"
                        ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "bg-[var(--surface)] text-[var(--muted-foreground)] border border-[var(--border)]",
                    )}
                  >
                    {direction === "out" ? "General expense" : "General receipt"}
                  </button>
                </div>
              </div>

              {recipientMode === "existing" && (
                <div className="space-y-2">
                  {people.length > 8 && (
                    <input
                      type="text"
                      value={personSearch}
                      onChange={(e) => setPersonSearch(e.target.value)}
                      placeholder="Filter contacts by name or mobile..."
                      className={INPUT_CONTROL_CLASS}
                      disabled={!targetWorkspaceId}
                    />
                  )}
                  <select
                    value={personId}
                    onChange={(e) => setPersonId(e.target.value)}
                    className={SELECT_CONTROL_CLASS}
                    disabled={!targetWorkspaceId}
                  >
                    <option value="">
                      {targetWorkspaceId
                        ? "Choose contact..."
                        : "Select workspace first"}
                    </option>
                    {workspacePeople.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.fullName}
                        {p.mobile ? ` · ${p.mobile}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {recipientMode === "new" && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    required
                    placeholder="Full name *"
                    value={newPersonName}
                    onChange={(e) => setNewPersonName(e.target.value)}
                    className={INPUT_CONTROL_CLASS}
                  />
                  <input
                    placeholder="Mobile (optional)"
                    value={newPersonMobile}
                    onChange={(e) => setNewPersonMobile(e.target.value)}
                    className={INPUT_CONTROL_CLASS}
                  />
                  <select
                    value={newPersonRole}
                    onChange={(e) =>
                      setNewPersonRole(e.target.value as PersonRole | "")
                    }
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="">Role (optional)</option>
                    {PERSON_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {PERSON_ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {recipientMode === "general" && (
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  {direction === "out"
                    ? "General expense — no contact linked."
                    : "General receipt — no contact linked."}
                </p>
              )}
            </div>

            {/* 3. Amount & Date */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Amount *
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-2.5 text-sm font-semibold text-[var(--muted-foreground)]">
                    ₹
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="Enter amount"
                    className={cn(INPUT_CONTROL_CLASS, "pl-7 font-semibold tabular-nums")}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Date *
                </label>
                <input
                  type="date"
                  required
                  value={txDate}
                  onChange={(e) => setTxDate(e.target.value)}
                  className={INPUT_CONTROL_CLASS}
                />
              </div>
            </div>

            {/* 4. Purpose & Category */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Purpose *
                </label>
                <input
                  type="text"
                  required
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  placeholder="What was this for?"
                  className={INPUT_CONTROL_CLASS}
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    Category *
                  </label>
                  {targetWorkspaceId && (
                    <button
                      type="button"
                      onClick={() => setShowAddCategory((prev) => !prev)}
                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--net-text)] hover:underline cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      {showAddCategory ? "Cancel" : "Add custom"}
                    </button>
                  )}
                </div>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {workspaceCustomCategories.length > 0 && (
                    <optgroup label="Custom Categories (This Workspace)">
                      {workspaceCustomCategories.map((c) => (
                        <option key={c.id} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {categoryGroups.map((grp) => (
                    <optgroup key={grp.group} label={grp.group}>
                      {grp.items.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {showAddCategory && targetWorkspaceId && (
                  <div className="flex items-center gap-1.5 pt-1">
                    <input
                      type="text"
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      placeholder="New category name"
                      className={INPUT_CONTROL_CLASS}
                    />
                    <button
                      type="button"
                      disabled={addingCategory || newCategoryName.trim().length < 2}
                      onClick={handleQuickAddCategory}
                      className={PRIMARY_BUTTON_CLASS}
                    >
                      {addingCategory ? "Saving..." : "Add"}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 5. Settle Existing Payable / Receivable & Related Project */}
            {(workspaceOpenObligations.length > 0 || Boolean(targetWorkspaceId)) && (
              <div
                className={cn(
                  "grid grid-cols-1 gap-3",
                  workspaceOpenObligations.length > 0 && "sm:grid-cols-2",
                )}
              >
                {workspaceOpenObligations.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--foreground)]">
                      Settle {direction === "out" ? "Payable" : "Receivable"} (optional)
                    </label>
                    <select
                      value={obligationId}
                      onChange={(e) => {
                        const obId = e.target.value;
                        setObligationId(obId);
                        const ob = workspaceOpenObligations.find(
                          (item) => item.id === obId,
                        );
                        if (ob) {
                          if (ob.personId) {
                            setRecipientMode("existing");
                            setPersonId(ob.personId);
                          }
                          if (ob.projectId) setProjectId(ob.projectId);
                          if (!amount) setAmount(String(ob.remainingAmount));
                          if (!purpose) setPurpose(`Settlement: ${ob.title}`);
                        }
                      }}
                      className={SELECT_CONTROL_CLASS}
                    >
                      <option value="">None (standalone entry)</option>
                      {workspaceOpenObligations.map((ob) => (
                        <option key={ob.id} value={ob.id}>
                          {ob.title} · Rem {formatCurrency(ob.remainingAmount)}
                        </option>
                      ))}
                    </select>
                    {selectedObligation && (
                      <p className="text-[11px] text-[var(--muted-foreground)] tabular-nums">
                        Orig {formatCurrency(selectedObligation.expectedAmount)} · Settled{" "}
                        {formatCurrency(selectedObligation.settledAmount)} · Remaining{" "}
                        <span className="font-semibold text-[var(--foreground)]">
                          {formatCurrency(selectedObligation.remainingAmount)}
                        </span>
                      </p>
                    )}
                  </div>
                )}

                {targetWorkspaceId && (
                  <ProjectSelectorField
                    id="money-tx-project"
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
                )}

                {targetWorkspaceId &&
                  properties.some((p) => p.workspaceId === targetWorkspaceId) && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="money-tx-property"
                        className="text-xs font-medium text-[var(--foreground)]"
                      >
                        Property / Land Asset (optional)
                      </label>
                      <select
                        id="money-tx-property"
                        value={propertyId}
                        onChange={(e) => setPropertyId(e.target.value)}
                        className={SELECT_CONTROL_CLASS}
                      >
                        <option value="">No specific property</option>
                        {properties
                          .filter((p) => p.workspaceId === targetWorkspaceId)
                          .map((prop) => (
                            <option key={prop.id} value={prop.id}>
                              {prop.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
              </div>
            )}

            {/* 6. Payment Method, Status & Reference */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Payment Method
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
                      {METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Payment Status
                </label>
                <select
                  value={statusChoice}
                  onChange={(e) =>
                    setStatusChoice(e.target.value as "recorded" | "pending")
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="recorded">
                    {direction === "out" ? "Paid" : "Received"}
                  </option>
                  <option value="pending">Pending</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Reference
                </label>
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="Enter transaction reference"
                  className={INPUT_CONTROL_CLASS}
                />
              </div>
            </div>

            {/* 7. Evidence & Notes */}
            {r2Configured ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Attach Proof / Receipts (optional, multiple allowed)
                </label>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.heic"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    setProofFiles(files);
                  }}
                  className="block w-full text-xs text-[var(--muted-foreground)] file:mr-2 file:rounded-[10px] file:border file:border-[var(--border)] file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-[var(--foreground)]"
                />
                {proofFiles.length > 0 && (
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    {proofFiles.length} file{proofFiles.length === 1 ? "" : "s"} selected:{" "}
                    {proofFiles.map((f) => f.name).join(", ")}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Persistent cloud storage (R2) is not configured yet — save first, then attach temporary proof images inside Generate Payment Voucher for PDF export.
              </p>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Notes (optional)
              </label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Additional payment details..."
                className={TEXTAREA_CONTROL_CLASS}
              />
            </div>

            {/* Concise Pre-Save Summary */}
            {targetWorkspaceId && amount.trim() && (
              <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--foreground)]">
                Recording{" "}
                <span className="font-semibold tabular-nums">
                  {formatCurrency(Number(amount) || 0)}
                </span>{" "}
                <span className="font-medium">
                  {direction === "out" ? "Money Out" : "Money In"}
                </span>{" "}
                ({statusChoice === "recorded" ? (direction === "out" ? "Paid" : "Received") : "Pending"}) ·{" "}
                <span className="font-medium">{recipientLabel}</span> ·{" "}
                <span className="font-medium">
                  {selectedWorkspace?.name ?? "Workspace"}
                </span>
              </div>
            )}

            {submittedApproval && (
              <div className="flex flex-col gap-2 rounded-[12px] border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3.5 py-2.5 text-xs text-[var(--pending-text)]">
                <div className="font-semibold">
                  Pending Maker-Checker Approval{" "}
                  {submittedApproval.requestNumber
                    ? `(${submittedApproval.requestNumber})`
                    : ""}
                </div>
                <p>{submittedApproval.message}</p>
                {proofFiles.length > 0 && (
                  <p className="text-[11px] opacity-90">
                    Proof attachments can be added directly on the transaction after approval.
                  </p>
                )}
                {submittedApproval.requestId && (
                  <Link
                    href={`/approvals/${submittedApproval.requestId}`}
                    onClick={onClose}
                    className="font-semibold underline underline-offset-2"
                  >
                    Open approval request →
                  </Link>
                )}
              </div>
            )}

            {error && (
              <div className="flex items-start gap-2 rounded-[12px] border border-[var(--payable-border)] bg-[var(--payable-bg)] px-3.5 py-2.5 text-xs text-[var(--payable-text)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface)] px-5 py-3.5">
            {savedTxWithoutProof || submittedApproval ? (
              <button
                type="button"
                onClick={onClose}
                className={PRIMARY_BUTTON_CLASS}
              >
                Done
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className={PRIMARY_BUTTON_CLASS}
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {saving
                    ? "Saving..."
                    : direction === "out"
                      ? "Save Money Out"
                      : "Save Money In"}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
