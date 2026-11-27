"use client";

import * as React from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Loader2,
  Plus,
  QrCode,
  UserPlus,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { WorkspaceDestinationField } from "@/components/workspace/workspace-destination-field";
import {
  addPersonUpiAction,
  recordTransactionAction,
} from "@/lib/actions/business-actions";
import { toPaise } from "@/lib/finance/financial-rules";
import { formatCurrency } from "@/lib/format";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";

const INPUT_CONTROL_CLASS =
  "h-9 w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--charcoal)] focus:outline-none";
const TEXTAREA_CONTROL_CLASS =
  "w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--charcoal)] focus:outline-none";
const PRIMARY_BUTTON_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-[12px] bg-[var(--charcoal)] px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer";
const SECONDARY_BUTTON_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-4 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer";
import { cn } from "@/lib/utils";
import {
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
  PAYMENT_METHODS,
  PERSON_ROLES,
} from "@/lib/validation/business-schemas";
import type {
  ObligationRecord,
  PaymentMethod,
  PersonRole,
  PersonUpiRecord,
  Workspace,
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
  obligations: ObligationRecord[];
  upiAccounts: PersonUpiRecord[];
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
  obligations,
  upiAccounts,
}: RecordTransactionModalProps) {
  const router = useRouter();

  const [direction, setDirection] = React.useState<"in" | "out">(initialDirection);
  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState(
    () =>
      prefillObligation?.workspaceId ??
      (activeWorkspace.kind === "consolidated" ? "" : activeWorkspace.id),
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
  const [obligationId, setObligationId] = React.useState(
    () => prefillObligation?.id ?? "",
  );
  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethod>("upi");
  const [selectedUpiId, setSelectedUpiId] = React.useState("");
  const [showAddUpi, setShowAddUpi] = React.useState(false);
  const [newUpiId, setNewUpiId] = React.useState("");
  const [newUpiLabel, setNewUpiLabel] = React.useState("");
  const [addedUpis, setAddedUpis] = React.useState<PersonUpiRecord[]>([]);
  const [addingUpi, setAddingUpi] = React.useState(false);

  const [referenceNumber, setReferenceNumber] = React.useState("");
  const [statusChoice, setStatusChoice] = React.useState<"recorded" | "pending">(
    "recorded",
  );
  const [notes, setNotes] = React.useState("");
  const [proofFile, setProofFile] = React.useState<File | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const localUpis = React.useMemo(
    () => [...addedUpis, ...upiAccounts],
    [addedUpis, upiAccounts],
  );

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

  const workspaceProjects = React.useMemo(
    () => projects.filter((p) => p.workspaceId === targetWorkspaceId),
    [projects, targetWorkspaceId],
  );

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

  const personUpis = React.useMemo(
    () =>
      localUpis.filter(
        (u) => u.personId === personId && u.isActive,
      ),
    [localUpis, personId],
  );

  const defaultPersonUpiId = React.useMemo(() => {
    if (recipientMode !== "existing" || !personId) return "";
    const def = personUpis.find((u) => u.isDefault) ?? personUpis[0];
    return def ? def.upiId : "";
  }, [personId, recipientMode, personUpis]);

  const effectiveSelectedUpiId = selectedUpiId || defaultPersonUpiId;

  if (!open) return null;

  const categoryGroups =
    direction === "out" ? MONEY_OUT_CATEGORY_GROUPS : MONEY_IN_CATEGORY_GROUPS;
  const selectedWorkspace = workspaces.find((w) => w.id === targetWorkspaceId);
  const selectedPerson = people.find((p) => p.id === personId);
  const recipientLabel =
    recipientMode === "general"
      ? direction === "out"
        ? "General expense (no contact)"
        : "General receipt (no contact)"
      : recipientMode === "new"
        ? newPersonName.trim() || "New contact"
        : selectedPerson?.fullName || "No contact selected";

  async function handleQuickAddUpi() {
    if (addingUpi || !personId || !targetWorkspaceId || !newUpiId.trim()) return;
    setAddingUpi(true);
    setError(null);
    const res = await addPersonUpiAction({
      workspaceId: targetWorkspaceId,
      personId,
      upiId: newUpiId,
      label: newUpiLabel,
      isDefault: personUpis.length === 0,
      isActive: true,
    });
    setAddingUpi(false);
    if (res.status === "error" || !res.data) {
      setError(res.message ?? "Unable to save UPI ID.");
      return;
    }
    const added: PersonUpiRecord = {
      id: res.data.id,
      workspaceId: targetWorkspaceId,
      personId,
      upiId: res.data.upiId,
      displayName: null,
      label: newUpiLabel || null,
      isActive: true,
      isDefault: personUpis.length === 0,
      qrDocumentId: null,
      createdAt: new Date().toISOString(),
    };
    setAddedUpis((prev) => [added, ...prev]);
    setSelectedUpiId(added.upiId);
    setNewUpiId("");
    setNewUpiLabel("");
    setShowAddUpi(false);
  }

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

    const upiNote =
      paymentMethod === "upi" && effectiveSelectedUpiId
        ? `UPI: ${effectiveSelectedUpiId}`
        : "";
    const combinedNotes = [upiNote, notes.trim()].filter(Boolean).join("\n");

    const res = await recordTransactionAction({
      workspaceId: targetWorkspaceId,
      direction,
      amount: Number(trimmedAmount),
      transactionDate: txDate,
      purpose,
      category: category || (direction === "in" ? "Customer Payment" : "Vendor Payment"),
      paymentMethod,
      referenceNumber,
      status: statusChoice,
      notes: combinedNotes || null,
      personId: recipientMode === "existing" ? personId : null,
      newPersonName: recipientMode === "new" ? newPersonName : null,
      newPersonMobile: recipientMode === "new" ? newPersonMobile : null,
      newPersonRole:
        recipientMode === "new" && newPersonRole ? newPersonRole : "other",
      projectId: projectId || null,
      obligationId: obligationId || null,
    });

    if (res.status === "error" || !res.data) {
      setSaving(false);
      setError(res.message ?? "Unable to save transaction.");
      return;
    }

    if (proofFile && r2Configured) {
      const uploadRes = await uploadDocumentToR2Client({
        file: proofFile,
        workspaceId: targetWorkspaceId,
        category: "payment_proofs",
        title: `Proof: ${purpose}`,
        transactionId: res.data.id,
        personId: recipientMode === "existing" ? personId || null : null,
        projectId: projectId || null,
      });

      if (!uploadRes.ok) {
        setSaving(false);
        setError(
          `Transaction saved, but proof upload failed: ${uploadRes.error}`,
        );
        router.refresh();
        return;
      }
    }

    setSaving(false);
    onClose();
    router.refresh();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--charcoal)]/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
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
                  ? "bg-[var(--coral-bg)] text-[var(--coral-text)]"
                  : "bg-[var(--sage-bg)] text-[var(--sage-text)]",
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
                    ? "border-[var(--charcoal)] bg-[var(--charcoal)] text-white"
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
                    ? "border-[var(--charcoal)] bg-[var(--charcoal)] text-white"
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
                setProjectId("");
                setObligationId("");
                setSelectedUpiId("");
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
                        ? "bg-[var(--charcoal)] text-white"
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
                        ? "bg-[var(--charcoal)] text-white"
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
                        ? "bg-[var(--charcoal)] text-white"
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
                        {r.replace("_", " ")}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {recipientMode === "general" && (
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  {direction === "out"
                    ? "General expense — no contact linked (e.g. fuel, office supplies, bank charges)."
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
                    placeholder="0.00"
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
                  placeholder={
                    direction === "out"
                      ? "e.g. Cement bags for Site A"
                      : "e.g. Booking advance"
                  }
                  className={INPUT_CONTROL_CLASS}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Category *
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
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
              </div>
            </div>

            {/* 5. Settle Existing Payable / Receivable & Related Project */}
            {(workspaceOpenObligations.length > 0 ||
              workspaceProjects.length > 0) && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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

                {workspaceProjects.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--foreground)]">
                      Related Project (optional)
                    </label>
                    <select
                      value={projectId}
                      onChange={(e) => setProjectId(e.target.value)}
                      className={SELECT_CONTROL_CLASS}
                    >
                      <option value="">None</option>
                      {workspaceProjects.map((pr) => (
                        <option key={pr.id} value={pr.id}>
                          {pr.name}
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
                  placeholder="UTR / Cheque / Ref"
                  className={INPUT_CONTROL_CLASS}
                />
              </div>
            </div>

            {/* Person UPI Selector when UPI + Existing Person */}
            {paymentMethod === "upi" &&
              recipientMode === "existing" &&
              personId && (
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--foreground)]">
                      <QrCode className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                      Recipient UPI Account
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddUpi((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--net-text)] hover:underline cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      {showAddUpi ? "Cancel" : "Add UPI ID"}
                    </button>
                  </div>

                  {personUpis.length > 0 ? (
                    <select
                      value={effectiveSelectedUpiId}
                      onChange={(e) => setSelectedUpiId(e.target.value)}
                      className={SELECT_CONTROL_CLASS}
                    >
                      <option value="">Select saved UPI ID (optional)</option>
                      {personUpis.map((u) => (
                        <option key={u.id} value={u.upiId}>
                          {u.upiId}
                          {u.label ? ` (${u.label})` : ""}
                          {u.isDefault ? " · Default" : ""}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-[11px] text-[var(--muted-foreground)]">
                      No saved UPI IDs for {selectedPerson?.fullName}.
                    </p>
                  )}

                  {showAddUpi && (
                    <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                      <input
                        type="text"
                        value={newUpiId}
                        onChange={(e) => setNewUpiId(e.target.value)}
                        placeholder="name@bank"
                        className={INPUT_CONTROL_CLASS}
                      />
                      <input
                        type="text"
                        value={newUpiLabel}
                        onChange={(e) => setNewUpiLabel(e.target.value)}
                        placeholder="Label (optional)"
                        className={INPUT_CONTROL_CLASS}
                      />
                      <button
                        type="button"
                        disabled={addingUpi}
                        onClick={handleQuickAddUpi}
                        className={PRIMARY_BUTTON_CLASS}
                      >
                        {addingUpi ? "Saving..." : "Save UPI"}
                      </button>
                    </div>
                  )}
                </div>
              )}

            {/* 7. Evidence & Notes */}
            {r2Configured ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Attach Proof / Receipt (optional)
                </label>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.heic"
                  onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-[var(--muted-foreground)] file:mr-2 file:rounded-[10px] file:border file:border-[var(--border)] file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-[var(--foreground)]"
                />
              </div>
            ) : (
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Receipt attachments activate once Cloudflare R2 storage is configured.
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

            {error && (
              <div className="flex items-start gap-2 rounded-[12px] border border-[var(--payable-border)] bg-[var(--payable-bg)] px-3.5 py-2.5 text-xs text-[var(--payable-text)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] bg-[var(--surface)] px-5 py-3.5">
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
          </div>
        </form>
      </div>
    </div>
  );
}
