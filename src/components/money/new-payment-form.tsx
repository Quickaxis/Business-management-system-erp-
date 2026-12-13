"use client";

import * as React from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  Landmark,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Settings,
  Smartphone,
  Tag,
  Trash2,
  User,
  UserPlus,
  X,
} from "lucide-react";
import { BizFlowBottomSheet } from "@/components/ui/bizflow-bottom-sheet";
import { AiSmartPaymentBox } from "@/components/money/ai-smart-payment-box";
import { PaytmContactSheet } from "@/components/money/paytm-contact-sheet";
import {
  PaymentSuccessReceiptScreen,
  type SavedProofDocRef,
} from "@/components/money/payment-success-receipt-screen";
import {
  ProjectSelectorField,
  resolveProjectSelectionOnWorkspaceChange,
  type ProjectOption,
} from "@/components/projects/project-selector-field";
import {
  recordRecentWorkspaceId,
  resolveDefaultDestinationWorkspaceId,
  WorkspaceDestinationField,
} from "@/components/workspace/workspace-destination-field";
import { recordTransactionAction } from "@/lib/actions/business-actions";
import { getSafeClientActionError } from "@/lib/actions/action-error-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import {
  DEFAULT_PAYMENT_PURPOSES,
  deleteCustomPurposeForWorkspace,
  listCustomPurposesForWorkspace,
  renameCustomPurposeForWorkspace,
  resolveAndSaveCustomPurpose,
} from "@/lib/finance/custom-purposes";
import { dispatchTransactionRecorded } from "@/lib/finance/receipt-status";
import { pushOverlay } from "@/lib/mobile/overlay-stack";
import {
  isNativeAndroidRuntime,
  openAndroidAppSettings,
  pickSingleAndroidContact,
} from "@/lib/mobile/permissions";
import {
  matchContactByPhone,
  sanitizePickedContactName,
} from "@/lib/money/contact-matcher";
import {
  formatParsedPaymentSummaryWarnings,
  resolvePersonCandidates,
  resolvePurposeMatch,
  resolveWorkspaceCandidates,
  sanitizeExtractedPaymentFields,
  type ParseablePersonCandidate,
  type PaymentTextExtraction,
} from "@/lib/money/parse-payment-text";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { cn } from "@/lib/utils";
import type {
  ObligationRecord,
  PaymentMethod,
  TransactionRecord,
  Workspace,
} from "@/types/workspace";

function getLocalTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getLocalNowTime24(): string {
  const d = new Date();
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${min}`;
}

function format12HourTimeLabel(time24: string): string {
  const [hStr, mStr] = time24.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return time24;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function formatDisplayDate(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  const today = getLocalTodayIso();
  const formatted = new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
  return isoDate === today ? `Today, ${formatted}` : formatted;
}

function scrollInputIntoView(el: HTMLElement | null) {
  if (!el) return;
  window.setTimeout(() => {
    try {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      // Ignore unsupported scrollIntoView options
    }
  }, 180);
}

const METHOD_CARDS: {
  id: PaymentMethod;
  label: string;
  icon: typeof Banknote;
}[] = [
  { id: "cash", label: "Cash", icon: Banknote },
  { id: "upi", label: "UPI", icon: Smartphone },
  { id: "bank_transfer", label: "Bank", icon: Landmark },
  { id: "card", label: "Card", icon: CreditCard },
];

export interface NewPaymentFormProps {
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
  onClose: () => void;
  onSaved?: (tx: TransactionRecord) => void;
  showHeader?: boolean;
}

export function NewPaymentForm({
  initialDirection,
  prefillObligation = null,
  workspaces,
  activeWorkspace,
  r2Configured,
  people,
  projects,
  onClose,
  onSaved,
  showHeader = true,
}: NewPaymentFormProps) {
  const router = useRouter();
  const dateInputRef = React.useRef<HTMLInputElement>(null);
  const timeInputRef = React.useRef<HTMLInputElement>(null);

  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState(() =>
    prefillObligation
      ? prefillObligation.workspaceId
      : resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
  );
  const [direction, setDirection] = React.useState<"in" | "out">(
    prefillObligation
      ? prefillObligation.direction === "receivable"
        ? "in"
        : "out"
      : initialDirection,
  );
  const [amount, setAmount] = React.useState(() =>
    prefillObligation
      ? String(
          Math.max(
            0,
            prefillObligation.expectedAmount - prefillObligation.settledAmount,
          ) || "",
        )
      : "",
  );

  // Person / unified contact selection
  const [personId, setPersonId] = React.useState(
    () => prefillObligation?.personId ?? "",
  );
  const [selectedContactName, setSelectedContactName] = React.useState("");
  const [selectedContactPhone, setSelectedContactPhone] = React.useState("");
  const [contactSheetOpen, setContactSheetOpen] = React.useState(false);
  const [contactSheetInitialMode, setContactSheetInitialMode] = React.useState<
    "list" | "add"
  >("list");
  const [pickingContact, setPickingContact] = React.useState(false);
  const [contactPickerError, setContactPickerError] = React.useState<
    string | null
  >(null);
  const [contactPickerNeedsSettings, setContactPickerNeedsSettings] =
    React.useState(false);
  const [addingPerson, setAddingPerson] = React.useState(false);
  const [newPersonName, setNewPersonName] = React.useState("");
  const [newPersonMobile, setNewPersonMobile] = React.useState("");

  // Purpose selection
  const [purpose, setPurpose] = React.useState(
    () => prefillObligation?.title ?? "",
  );
  const [purposeSheetOpen, setPurposeSheetOpen] = React.useState(false);
  const [purposeSearch, setPurposeSearch] = React.useState("");
  const [addingCustomPurpose, setAddingCustomPurpose] = React.useState(false);
  const [purposeError, setPurposeError] = React.useState<string | null>(null);
  const [customPurposesVersion, setCustomPurposesVersion] = React.useState(0);
  const customPurposes = React.useMemo(() => {
    void customPurposesVersion;
    return listCustomPurposesForWorkspace(targetWorkspaceId);
  }, [targetWorkspaceId, customPurposesVersion]);
  const [newCustomPurposeDraft, setNewCustomPurposeDraft] = React.useState("");
  const [editingPurposeId, setEditingPurposeId] = React.useState<string | null>(
    null,
  );
  const [editingPurposeDraft, setEditingPurposeDraft] = React.useState("");

  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethod>("cash");
  const [txDate, setTxDate] = React.useState(() => getLocalTodayIso());
  const [txTime, setTxTime] = React.useState(() => getLocalNowTime24());

  // AI Smart Payment state (text-only)
  const [aiFilledBadge, setAiFilledBadge] = React.useState(false);
  const [aiPrompts, setAiPrompts] = React.useState<string[]>([]);
  const [ambiguousWorkspaces, setAmbiguousWorkspaces] = React.useState<
    Workspace[]
  >([]);
  const [ambiguousPeople, setAmbiguousPeople] = React.useState<
    ParseablePersonCandidate[]
  >([]);

  const [showOptionalDetails, setShowOptionalDetails] = React.useState(false);
  const [proofFiles, setProofFiles] = React.useState<File[]>([]);
  const [referenceNumber, setReferenceNumber] = React.useState("");
  const [projectId, setProjectId] = React.useState(
    () => prefillObligation?.projectId ?? "",
  );
  const [localProjects, setLocalProjects] = React.useState<ProjectOption[]>([]);
  const [notes, setNotes] = React.useState("");

  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [completedRecord, setCompletedRecord] = React.useState<{
    transaction: TransactionRecord;
    pendingSync: boolean;
    proofFilesForPdf: File[];
    proofDocuments: SavedProofDocRef[];
  } | null>(null);

  // Register standalone NewPaymentForm on the shared overlay stack when rendered
  // outside QuickCaptureDialog (showHeader === true). Child sheets (Contact,
  // Purpose, Workspace) push their own entries above it automatically.
  const onCloseRef = React.useRef(onClose);
  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  React.useEffect(() => {
    if (!showHeader) return;
    return pushOverlay("new-payment-form", () => onCloseRef.current(), "New Payment");
  }, [showHeader]);

  const selectableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );
  const selectedWorkspace = React.useMemo(
    () =>
      selectableWorkspaces.find((w) => w.id === targetWorkspaceId) ??
      activeWorkspace,
    [selectableWorkspaces, targetWorkspaceId, activeWorkspace],
  );

  const allProjects = React.useMemo(() => {
    const merged = [...localProjects, ...projects];
    const seen = new Set<string>();
    return merged.filter((p) => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  }, [localProjects, projects]);

  const workspacePeople = React.useMemo(() => {
    const scoped = people.filter(
      (p) =>
        p.workspaceId === targetWorkspaceId ||
        p.associatedWorkspaceIds.includes(targetWorkspaceId),
    );
    return scoped.length > 0 ? scoped : people;
  }, [people, targetWorkspaceId]);

  const selectedPerson = React.useMemo(
    () => workspacePeople.find((p) => p.id === personId) ?? null,
    [workspacePeople, personId],
  );

  const allPurposes = React.useMemo(() => {
    const seen = new Set<string>();
    const items: { id?: string; label: string; isCustom: boolean }[] = [];
    for (const cp of customPurposes) {
      const k = cp.label.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      items.push({ id: cp.id, label: cp.label, isCustom: true });
    }
    for (const def of DEFAULT_PAYMENT_PURPOSES) {
      const k = def.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      items.push({ label: def, isCustom: false });
    }
    return items;
  }, [customPurposes]);

  const filteredPurposes = React.useMemo(() => {
    const q = purposeSearch.trim().toLowerCase();
    if (!q) return allPurposes;
    return allPurposes.filter((item) => item.label.toLowerCase().includes(q));
  }, [allPurposes, purposeSearch]);

  function handleSaveCustomPurpose(labelToSave: string) {
    const res = resolveAndSaveCustomPurpose(targetWorkspaceId, labelToSave);
    if (res.error || !res.selectedLabel) {
      setPurposeError(res.error ?? "Enter a custom purpose name.");
      return;
    }
    setCustomPurposesVersion((v) => v + 1);
    setPurpose(res.selectedLabel);
    setPurposeSearch("");
    setNewCustomPurposeDraft("");
    setAddingCustomPurpose(false);
    setPurposeError(null);
    setPurposeSheetOpen(false);
  }

  async function handleOpenRecipientPicker() {
    setContactPickerError(null);
    setContactPickerNeedsSettings(false);
    if (!isNativeAndroidRuntime()) {
      setContactSheetInitialMode("list");
      setContactSheetOpen(true);
      return;
    }
    if (pickingContact) return;
    setPickingContact(true);
    try {
      const res = await pickSingleAndroidContact();
      if (res.status === "cancelled") {
        return;
      }
      if (res.status === "permanently_denied") {
        setContactPickerNeedsSettings(true);
        setContactPickerError(
          res.message ??
            "Contacts permission is blocked in Android Settings. Open Settings to allow access.",
        );
        return;
      }
      if (res.status === "permission_denied" || res.status === "error") {
        setContactPickerError(
          res.message ?? "Unable to pick contact right now. Please try again.",
        );
        return;
      }
      if (res.status === "unavailable") {
        setContactSheetInitialMode("list");
        setContactSheetOpen(true);
        return;
      }

      const cleanPhone = (res.phone ?? "").trim();
      const cleanName = sanitizePickedContactName(res.name);
      const displayLabel = cleanName || cleanPhone;
      if (!displayLabel) {
        return;
      }

      const phoneMatch = matchContactByPhone(cleanPhone, workspacePeople);
      setAddingPerson(false);
      setNewPersonName("");
      setNewPersonMobile("");
      if (phoneMatch.kind === "exact") {
        setPersonId(phoneMatch.matches[0].id);
        setSelectedContactName("");
        setSelectedContactPhone("");
      } else {
        // Unmatched or ambiguous: retain selected contact name & phone without
        // creating duplicate BizFlow People or linking an ambiguous record.
        setPersonId("");
        setSelectedContactName(displayLabel);
        setSelectedContactPhone(cleanPhone);
      }
    } finally {
      setPickingContact(false);
    }
  }

  function handleAiExtracted(rawExtracted: PaymentTextExtraction) {
    setError(null);
    setAiFilledBadge(true);
    const extracted = sanitizeExtractedPaymentFields(
      rawExtracted,
      selectableWorkspaces,
    );

    if (extracted.direction) {
      setDirection(extracted.direction);
    }
    if (extracted.amount !== null && extracted.amount > 0) {
      setAmount(String(extracted.amount));
    }

    const wsRes = resolveWorkspaceCandidates(
      extracted.workspaceName,
      selectableWorkspaces,
    );
    let nextWsId = targetWorkspaceId;
    if (wsRes.matchedWorkspaceId) {
      nextWsId = wsRes.matchedWorkspaceId;
      recordRecentWorkspaceId(nextWsId);
      setTargetWorkspaceId(nextWsId);
      setAmbiguousWorkspaces([]);
      setProjectId((prev) =>
        resolveProjectSelectionOnWorkspaceChange(allProjects, nextWsId, prev),
      );
    } else {
      setAmbiguousWorkspaces(wsRes.ambiguousWorkspaces);
    }

    const scopedPeople = people.filter(
      (p) =>
        p.workspaceId === nextWsId ||
        p.associatedWorkspaceIds.includes(nextWsId),
    );
    const personPool = scopedPeople.length > 0 ? scopedPeople : people;
    const personRes = resolvePersonCandidates(
      extracted.personName,
      personPool,
    );
    if (personRes.matchedPersonId) {
      setAddingPerson(false);
      setNewPersonName("");
      setNewPersonMobile("");
      setSelectedContactName("");
      setSelectedContactPhone("");
      setPersonId(personRes.matchedPersonId);
      setAmbiguousPeople([]);
    } else if (personRes.ambiguousPeople.length > 1) {
      setAmbiguousPeople(personRes.ambiguousPeople);
    } else if (extracted.personName) {
      setAddingPerson(false);
      setNewPersonName("");
      setNewPersonMobile("");
      setPersonId("");
      setSelectedContactName(extracted.personName);
      setSelectedContactPhone("");
      setAmbiguousPeople([]);
    } else {
      setAmbiguousPeople([]);
    }

    const availablePurposeLabels = [
      ...listCustomPurposesForWorkspace(nextWsId).map((p) => p.label),
      ...DEFAULT_PAYMENT_PURPOSES,
    ];
    const resolvedPurpose = resolvePurposeMatch(
      extracted.purpose,
      availablePurposeLabels,
    );
    if (resolvedPurpose) {
      setPurpose(resolvedPurpose);
    }

    if (extracted.paymentMethod === "cash") setPaymentMethod("cash");
    else if (extracted.paymentMethod === "upi") setPaymentMethod("upi");
    else if (extracted.paymentMethod === "bank")
      setPaymentMethod("bank_transfer");
    else if (extracted.paymentMethod === "card") setPaymentMethod("card");

    if (extracted.date) setTxDate(extracted.date);
    if (extracted.time) setTxTime(extracted.time);
    if (extracted.referenceNumber) {
      setReferenceNumber(extracted.referenceNumber);
      setShowOptionalDetails(true);
    }
    if (extracted.notes) {
      setNotes(extracted.notes);
      setShowOptionalDetails(true);
    }

    setAiPrompts(
      formatParsedPaymentSummaryWarnings(extracted, personRes, wsRes),
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError(null);

    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      setError("Enter a valid positive amount.");
      return;
    }
    if (!targetWorkspaceId) {
      setError("Select a company / workspace.");
      return;
    }
    if (addingPerson && !newPersonName.trim()) {
      setError("Enter the new contact's name or switch to General.");
      return;
    }

    const resolvedPurpose =
      purpose.trim() ||
      (direction === "out" ? "General Expense" : "Business Income");
    const effectiveTime = txTime || getLocalNowTime24();
    const localDateObj = new Date(`${txDate}T${effectiveTime}:00`);
    const isoTimestamp = Number.isNaN(localDateObj.getTime())
      ? new Date().toISOString()
      : localDateObj.toISOString();
    const formattedTime12 = format12HourTimeLabel(effectiveTime);
    const contactNote =
      !addingPerson && !personId && selectedContactName
        ? `Contact: ${selectedContactName}${selectedContactPhone ? ` (${selectedContactPhone})` : ""}`
        : null;
    const mergedNotes = [
      notes.trim() || null,
      contactNote,
      `Time: ${formattedTime12}`,
    ]
      .filter(Boolean)
      .join(" | ");

    setSaving(true);
    let res;
    try {
      res = await recordTransactionAction({
        workspaceId: targetWorkspaceId,
        direction,
        amount: numAmount,
        transactionDate: isoTimestamp,
        purpose: resolvedPurpose,
        category: resolvedPurpose,
        paymentMethod,
        referenceNumber: referenceNumber.trim() || undefined,
        status:
          proofFiles.length > 0 && r2Configured ? "proof_attached" : "recorded",
        personId: addingPerson ? undefined : personId || undefined,
        newPersonName: addingPerson ? newPersonName.trim() : undefined,
        newPersonMobile: addingPerson
          ? newPersonMobile.trim() || undefined
          : undefined,
        projectId: projectId || undefined,
        obligationId: prefillObligation?.id,
        notes: mergedNotes || undefined,
      });
    } catch (err) {
      setSaving(false);
      const safe = getSafeClientActionError(err, "Unable to record payment.");
      setError(safe.message);
      return;
    }

    if (res.status === "error" || !res.data) {
      setSaving(false);
      setError(res.message ?? "Unable to record payment.");
      return;
    }

    recordRecentWorkspaceId(targetWorkspaceId);
    const isOfflineQueued = Boolean(
      (res.data as { queuedOffline?: boolean }).queuedOffline,
    );

    const savedRecord: TransactionRecord = {
      id: res.data.id,
      workspaceId: targetWorkspaceId,
      workspaceName: selectedWorkspace?.name ?? "Workspace",
      workspaceKind:
        selectedWorkspace?.kind === "personal" ? "personal" : "company",
      personId:
        res.data.personId ?? (!addingPerson ? personId || null : null),
      personName: addingPerson
        ? newPersonName.trim() || null
        : selectedPerson?.fullName ?? (selectedContactName || null),
      projectId: projectId || null,
      projectName: allProjects.find((p) => p.id === projectId)?.name ?? null,
      propertyId: null,
      propertyName: null,
      obligationId: prefillObligation?.id ?? null,
      direction,
      amount: numAmount,
      currency: "INR",
      transactionDate: isoTimestamp,
      purpose: resolvedPurpose,
      category: resolvedPurpose,
      paymentMethod,
      referenceNumber: referenceNumber.trim() || null,
      status: isOfflineQueued ? "pending" : "recorded",
      notes: mergedNotes || null,
      createdAt: new Date().toISOString(),
    };

    const uploadedDocs: SavedProofDocRef[] = [];
    const uploadErrors: string[] = [];
    if (!isOfflineQueued && proofFiles.length > 0 && r2Configured) {
      for (const file of proofFiles) {
        const up = await uploadDocumentToR2Client({
          file,
          workspaceId: targetWorkspaceId,
          category: "payment_proofs",
          title: `Proof: ${resolvedPurpose}`,
          transactionId: res.data.id,
          personId: savedRecord.personId,
          projectId: projectId || null,
        });
        if (up.ok && up.documentId) {
          uploadedDocs.push({
            id: up.documentId,
            fileName: file.name,
            title: `Proof: ${resolvedPurpose}`,
            mimeType: file.type || null,
          });
        } else if (!up.ok) {
          uploadErrors.push(up.error ?? "Upload failed");
        }
      }
      if (uploadedDocs.length > 0) {
        savedRecord.status = "proof_attached";
      }
    }

    onSaved?.(savedRecord);
    dispatchTransactionRecorded(savedRecord);
    invalidateModulesForDomain("transaction");
    if (addingPerson) invalidateModulesForDomain("person");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));

    if (uploadErrors.length > 0) {
      setError(
        `Payment saved, but proof upload failed (${uploadErrors[0]}). You can retry from the transaction detail view.`,
      );
    }

    setSaving(false);
    setCompletedRecord({
      transaction: savedRecord,
      pendingSync: isOfflineQueued,
      proofFilesForPdf: proofFiles,
      proofDocuments: uploadedDocs,
    });
  }

  function resetForAnotherPayment() {
    setCompletedRecord(null);
    setError(null);
    setAmount("");
    setPersonId("");
    setSelectedContactName("");
    setSelectedContactPhone("");
    setAddingPerson(false);
    setNewPersonName("");
    setNewPersonMobile("");
    setPurpose("");
    setReferenceNumber("");
    setNotes("");
    setProofFiles([]);
    setShowOptionalDetails(false);
    setAiFilledBadge(false);
    setAiPrompts([]);
    setAmbiguousPeople([]);
    setAmbiguousWorkspaces([]);
    setTxDate(getLocalTodayIso());
    setTxTime(getLocalNowTime24());
  }

  if (completedRecord) {
    return (
      <div className="space-y-4 p-4">
        {showHeader && (
          <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <Image
                src="/brand/bizflow-icon.png"
                alt="BizFlow"
                width={26}
                height={26}
                className="h-6.5 w-6.5 rounded-lg object-cover"
              />
              <span className="text-sm font-semibold text-[var(--foreground)]">
                BizFlow | Payment Receipt
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <PaymentSuccessReceiptScreen
          transaction={completedRecord.transaction}
          pendingSync={completedRecord.pendingSync}
          proofFiles={completedRecord.proofFilesForPdf}
          proofDocuments={completedRecord.proofDocuments}
          onAddAnother={resetForAnotherPayment}
          onViewTransaction={() => {
            const txId = completedRecord.transaction.id;
            onClose();
            router.push(`/money/${txId}`);
          }}
          onDone={onClose}
        />
      </div>
    );
  }

  const formattedBtnAmount =
    amount && Number.isFinite(Number(amount)) && Number(amount) > 0
      ? ` ₹${new Intl.NumberFormat("en-IN").format(Number(amount))}`
      : "";

  const personDisplayLabel = addingPerson
    ? newPersonName.trim()
      ? `${newPersonName.trim()} (New)`
      : "New Contact"
    : selectedPerson
      ? selectedPerson.fullName
      : selectedContactName
        ? selectedContactPhone && selectedContactName !== selectedContactPhone
          ? `${selectedContactName} · ${selectedContactPhone}`
          : selectedContactName
        : "Select person or phone contact...";

  const hasRecipientSelected = Boolean(
    addingPerson || personId || selectedContactName,
  );

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3.5 p-3.5 sm:p-4"
    >
      {/* A. Header (when standalone modal) */}
      {showHeader && (
        <div className="space-y-2.5 border-b border-[#e6dfd3] pb-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Image
                src="/brand/bizflow-icon.png"
                alt="BizFlow"
                width={28}
                height={28}
                className="h-7 w-7 rounded-lg object-cover ring-1 ring-black/10"
              />
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[var(--muted-foreground)]">
                  BizFlow
                </span>
                <span className="text-[var(--border-strong)]">|</span>
                <h2 className="text-sm font-semibold text-[var(--foreground)]">
                  New Payment
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {selectableWorkspaces.length > 1 && (
            <WorkspaceDestinationField
              compact
              value={targetWorkspaceId}
              onChange={(wsId) => {
                setTargetWorkspaceId(wsId);
                setPersonId("");
                setProjectId((prev) =>
                  resolveProjectSelectionOnWorkspaceChange(
                    allProjects,
                    wsId,
                    prev,
                  ),
                );
              }}
            />
          )}
        </div>
      )}

      {/* 1. Money Out / Money In Selector */}
      <div className="grid grid-cols-2 gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/70 p-1">
        <button
          type="button"
          onClick={() => setDirection("out")}
          className={cn(
            "flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-all cursor-pointer",
            direction === "out"
              ? "bg-[var(--money-out-bg)] text-[var(--money-out-text)] shadow-2xs ring-1 ring-[var(--money-out-border)]"
              : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
          )}
        >
          <ArrowUpRight className="h-4 w-4" />
          <div className="text-left leading-tight">
            <div>Money Out</div>
            <div className="text-[10px] font-normal opacity-80">(Payment)</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setDirection("in")}
          className={cn(
            "flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition-all cursor-pointer",
            direction === "in"
              ? "bg-[var(--money-in-bg)] text-[var(--money-in-text)] shadow-2xs ring-1 ring-[var(--money-in-border)]"
              : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
          )}
        >
          <ArrowDownLeft className="h-4 w-4" />
          <div className="text-left leading-tight">
            <div>Money In</div>
            <div className="text-[10px] font-normal opacity-80">(Receipt)</div>
          </div>
        </button>
      </div>

      {/* 2. Amount (NO autoFocus — keyboard opens ONLY on explicit tap) */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 shadow-2xs">
        <label
          htmlFor="np-amount"
          className="block text-[11px] font-medium text-[var(--muted-foreground)]"
        >
          Amount
        </label>
        <div className="mt-0.5 flex items-baseline gap-1.5">
          <span className="text-2xl font-bold text-[var(--foreground)]">₹</span>
          <input
            id="np-amount"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            required
            value={amount}
            onFocus={(e) => scrollInputIntoView(e.currentTarget)}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0"
            className="w-full bg-transparent text-3xl font-bold tabular-nums text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]/40 focus:outline-none"
          />
        </div>
      </div>

      {/* 3. AI Smart Payment Entry (Text Only) */}
      <AiSmartPaymentBox
        workspaceNames={selectableWorkspaces.map((w) =>
          w.kind === "personal" ? "General" : w.name,
        )}
        purposeNames={allPurposes.map((p) => p.label)}
        todayIso={txDate}
        aiFilledBadge={aiFilledBadge}
        prompts={aiPrompts}
        onExtracted={handleAiExtracted}
        onClearBadge={() => {
          setAiFilledBadge(false);
          setAiPrompts([]);
          setAmbiguousPeople([]);
          setAmbiguousWorkspaces([]);
        }}
      />

      {ambiguousWorkspaces.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 p-2 text-[11px]">
          <span className="font-semibold text-amber-950">Pick company:</span>
          {ambiguousWorkspaces.map((w) => (
            <button
              key={w.id}
              type="button"
              onClick={() => {
                setTargetWorkspaceId(w.id);
                setAmbiguousWorkspaces([]);
              }}
              className="rounded-lg border border-amber-300 bg-white px-2 py-1 font-medium text-[#191a17] cursor-pointer"
            >
              {w.name}
            </button>
          ))}
        </div>
      )}

      {ambiguousPeople.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 p-2 text-[11px]">
          <span className="font-semibold text-amber-950">Pick contact:</span>
          {ambiguousPeople.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setAddingPerson(false);
                setPersonId(p.id);
                setAmbiguousPeople([]);
              }}
              className="rounded-lg border border-amber-300 bg-white px-2 py-1 font-medium text-[#191a17] cursor-pointer"
            >
              {p.fullName}
              {p.mobile ? ` (${p.mobile})` : ""}
            </button>
          ))}
        </div>
      )}

      {/* 4. Paid To / Received From (Direct Native Picker on Android + Explicit Add New Person) */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={pickingContact}
            onClick={() => void handleOpenRecipientPicker()}
            className="flex h-11 flex-1 min-w-0 items-center justify-between gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-left text-xs shadow-2xs hover:bg-[var(--surface-subtle)]/50 disabled:opacity-60 cursor-pointer"
          >
            <span className="flex min-w-0 items-center gap-2">
              {pickingContact ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#5b4ce6]" />
              ) : (
                <User className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
              )}
              <span className="shrink-0 text-[11px] font-medium text-[var(--muted-foreground)]">
                {direction === "out" ? "Paid To" : "Received From"}
              </span>
              <span
                className={cn(
                  "truncate",
                  hasRecipientSelected
                    ? "font-semibold text-[var(--foreground)]"
                    : "font-normal text-[var(--muted-foreground)]/65",
                )}
              >
                {personDisplayLabel}
              </span>
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
          </button>

          {hasRecipientSelected && (
            <button
              type="button"
              aria-label="Clear recipient"
              onClick={() => {
                setAddingPerson(false);
                setPersonId("");
                setSelectedContactName("");
                setSelectedContactPhone("");
                setNewPersonName("");
                setNewPersonMobile("");
              }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            aria-label="Add New Person"
            onClick={() => {
              setContactPickerError(null);
              setContactSheetInitialMode("add");
              setContactSheetOpen(true);
            }}
            className="inline-flex h-11 shrink-0 items-center gap-1 rounded-2xl border border-[#ddd6fe] bg-[#f3f0ff] px-3 text-xs font-semibold text-[#4f46e5] hover:bg-[#e9e3ff] cursor-pointer"
          >
            <UserPlus className="h-3.5 w-3.5" />
            <span>Add New</span>
          </button>
        </div>

        {contactPickerError && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
            <span>{contactPickerError}</span>
            {contactPickerNeedsSettings ? (
              <button
                type="button"
                onClick={() => void openAndroidAppSettings()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#191a17] px-2.5 py-1 font-semibold text-white cursor-pointer"
              >
                <Settings className="h-3 w-3" />
                Settings
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleOpenRecipientPicker()}
                className="shrink-0 rounded-lg bg-[#5b4ce6] px-2.5 py-1 font-semibold text-white cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        )}
      </div>

      {/* 5. Purpose (Bottom Sheet + Quick Chips) */}
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => {
            setPurposeSearch("");
            setPurposeSheetOpen(true);
          }}
          className="flex h-11 w-full items-center justify-between gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 text-left text-xs shadow-2xs hover:bg-[var(--surface-subtle)]/50 cursor-pointer"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Tag className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
            <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
              Purpose
            </span>
            <span
              className={cn(
                "truncate font-semibold",
                purpose
                  ? "text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)]/65 font-normal",
              )}
            >
              {purpose || "Tap to select or type purpose..."}
            </span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          {DEFAULT_PAYMENT_PURPOSES.slice(0, 4).map((chip) => {
            const active = purpose.toLowerCase() === chip.toLowerCase();
            return (
              <button
                key={chip}
                type="button"
                onClick={() => setPurpose(chip)}
                className={cn(
                  "rounded-full border px-3 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                  active
                    ? "border-[#5b4ce6] bg-[#f1efff] text-[#4f46e5]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                {chip}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              setPurposeSearch("");
              setPurposeSheetOpen(true);
            }}
            className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11px] font-medium text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
          >
            More
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* 6. Payment Method */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-2xs space-y-2">
        <span className="block text-[11px] font-medium text-[var(--muted-foreground)]">
          Payment Method
        </span>
        <div className="grid grid-cols-4 gap-2">
          {METHOD_CARDS.map((m) => {
            const Icon = m.icon;
            const active = paymentMethod === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setPaymentMethod(m.id)}
                className={cn(
                  "relative flex flex-col items-center justify-center gap-1 rounded-xl border py-2.5 text-[11px] font-semibold transition-all cursor-pointer",
                  active
                    ? "border-[#5b4ce6] bg-[#f5f3ff] text-[#4f46e5] shadow-2xs"
                    : "border-[var(--border)] bg-[var(--surface-subtle)]/40 text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                {active && (
                  <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#4f46e5] text-white">
                    <Check className="h-2.5 w-2.5" />
                  </span>
                )}
                <Icon className="h-4 w-4" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 7. Date & Time */}
      <div className="grid grid-cols-2 gap-2">
        <div
          onClick={() =>
            dateInputRef.current?.showPicker?.() ??
            dateInputRef.current?.focus()
          }
          className="relative flex h-11 cursor-pointer items-center justify-between gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3 shadow-2xs"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
            <span className="truncate text-[11px] font-semibold text-[var(--foreground)]">
              {formatDisplayDate(txDate)}
            </span>
          </span>
          <input
            ref={dateInputRef}
            type="date"
            value={txDate}
            onChange={(e) => setTxDate(e.target.value)}
            aria-label="Payment date"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
        </div>

        <div
          onClick={() =>
            timeInputRef.current?.showPicker?.() ??
            timeInputRef.current?.focus()
          }
          className="relative flex h-11 cursor-pointer items-center justify-between gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3 shadow-2xs"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
            <span className="truncate text-[11px] font-semibold text-[var(--foreground)]">
              {format12HourTimeLabel(txTime)}
            </span>
          </span>
          <input
            ref={timeInputRef}
            type="time"
            value={txTime}
            onChange={(e) => setTxTime(e.target.value)}
            aria-label="Payment time"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
        </div>
      </div>

      {/* 8. Add Details (Optional — collapsed by default) */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xs">
        <button
          type="button"
          onClick={() => setShowOptionalDetails((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left cursor-pointer"
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <Paperclip className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-[var(--foreground)]">
                Add Details{" "}
                <span className="font-normal text-[var(--muted-foreground)]">
                  (Optional)
                </span>
              </span>
              <span className="block truncate text-[10px] text-[var(--muted-foreground)]">
                Bill / proof, reference (UTR), project, notes
              </span>
            </span>
          </span>
          {showOptionalDetails ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
          )}
        </button>

        {showOptionalDetails && (
          <div className="space-y-3 border-t border-[var(--border)] px-3.5 py-3">
            {r2Configured && (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[var(--foreground)]">
                  Bill / Payment Proof
                </label>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  multiple
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) setProofFiles(files);
                  }}
                  className="block w-full text-xs text-[var(--muted-foreground)] file:mr-2 file:rounded-lg file:border file:border-[var(--border)] file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-[var(--foreground)]"
                />
                {proofFiles.length > 0 && (
                  <p className="text-[11px] text-[var(--money-in-text)]">
                    {proofFiles.length} file(s) selected ({proofFiles[0]?.name})
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--foreground)]">
                UPI / Bank Reference (UTR)
              </label>
              <input
                type="text"
                value={referenceNumber}
                onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Optional UTR / reference ID"
                className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-xs focus:outline-none"
              />
            </div>

            {targetWorkspaceId && (
              <ProjectSelectorField
                id="np-project"
                workspaceId={targetWorkspaceId}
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

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--foreground)]">
                Notes
              </label>
              <textarea
                rows={2}
                value={notes}
                onFocus={(e) => scrollInputIntoView(e.currentTarget)}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional payment notes"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 9. Sticky Record Payment Action */}
      <div className="sticky bottom-0 z-10 -mx-3.5 sm:-mx-4 bg-[#faf7f2]/95 px-3.5 sm:px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] backdrop-blur-xs border-t border-[#e6dfd3]/70">
        <button
          type="submit"
          disabled={saving}
          className={cn(
            "flex h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50 cursor-pointer",
            direction === "out"
              ? "bg-gradient-to-r from-[#4f46e5] to-[#6d28d9]"
              : "bg-gradient-to-r from-[#059669] to-[#4f46e5]",
          )}
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Check className="h-4 w-4" />
          )}
          {saving
            ? "Recording..."
            : direction === "out"
              ? `Record Payment${formattedBtnAmount}`
              : `Record Receipt${formattedBtnAmount}`}
        </button>
      </div>

      {/* Contact / Add New Person Bottom Sheet (used for Web & Add New Person) */}
      <PaytmContactSheet
        open={contactSheetOpen}
        onClose={() => setContactSheetOpen(false)}
        direction={direction}
        people={workspacePeople}
        selectedPersonId={personId}
        selectedContactName={selectedContactName}
        selectedContactPhone={selectedContactPhone}
        initialMode={contactSheetInitialMode}
        onSelectContact={(contact) => {
          setAddingPerson(false);
          setNewPersonName("");
          setNewPersonMobile("");
          if (contact.matchedPersonId) {
            setPersonId(contact.matchedPersonId);
            setSelectedContactName("");
            setSelectedContactPhone("");
          } else {
            setPersonId("");
            setSelectedContactName(contact.name);
            setSelectedContactPhone(contact.phone);
          }
        }}
        onConfirmNewPerson={(name, mobile) => {
          setPersonId("");
          setSelectedContactName("");
          setSelectedContactPhone("");
          setAddingPerson(true);
          setNewPersonName(name);
          setNewPersonMobile(mobile);
        }}
      />

      {/* Purpose Searchable Bottom Sheet */}
      <BizFlowBottomSheet
        open={purposeSheetOpen}
        onClose={() => {
          setPurposeSheetOpen(false);
          setAddingCustomPurpose(false);
          setPurposeError(null);
        }}
        title="Select or Type Purpose"
        ariaLabel="Select or Create Purpose"
        closeAriaLabel="Close purpose selector"
        overlayId="new-payment-purpose-sheet"
        maxHeightClassName="max-h-[84dvh]"
        scrollContainerClassName="px-4 pt-1 pb-2 space-y-1.5"
        fixedSubheader={
          <div className="px-4 pt-3 pb-2 space-y-2">
            <div className="flex items-center gap-2 rounded-xl border border-[#e5ded2] bg-white px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-[#8a8275]" />
              <input
                type="text"
                value={purposeSearch}
                onChange={(e) => setPurposeSearch(e.target.value)}
                placeholder="Search purpose..."
                className="w-full bg-transparent text-xs text-[#191a17] focus:outline-none"
              />
            </div>

            {purposeSearch.trim() &&
              !allPurposes.some(
                (i) =>
                  i.label.toLowerCase() ===
                  purposeSearch.trim().toLowerCase(),
              ) && (
                <button
                  type="button"
                  onClick={() => handleSaveCustomPurpose(purposeSearch)}
                  className="flex w-full items-center gap-2 rounded-xl border border-[#ddd6fe] bg-[#f3f0ff] px-3 py-2 text-left text-xs font-semibold text-[#4f46e5] cursor-pointer"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span>Use &amp; Save &ldquo;{purposeSearch.trim()}&rdquo;</span>
                </button>
              )}
          </div>
        }
        fixedFooter={
          <div className="border-t border-[#e6dfd3] bg-[#faf7f2] px-4 pt-2.5 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] space-y-2">
            {!addingCustomPurpose ? (
              <button
                type="button"
                onClick={() => {
                  setPurposeError(null);
                  setAddingCustomPurpose(true);
                }}
                className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#ddd6fe] bg-[#f3f0ff] px-3 text-xs font-semibold text-[#4f46e5] hover:bg-[#e9e3ff] cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Add Custom Purpose</span>
              </button>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly={false}
                    disabled={false}
                    enterKeyHint="done"
                    autoComplete="off"
                    value={newCustomPurposeDraft}
                    onChange={(e) => {
                      setNewCustomPurposeDraft(e.target.value);
                      if (purposeError) setPurposeError(null);
                    }}
                    onFocus={(e) => {
                      scrollInputIntoView(e.currentTarget);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleSaveCustomPurpose(newCustomPurposeDraft);
                      }
                    }}
                    placeholder="Enter your custom purpose..."
                    className="h-10 flex-1 rounded-xl border border-[#cfc4b2] bg-white px-3 text-xs text-[#191a17] focus:outline-none focus:ring-2 focus:ring-[#5b4ce6]/25"
                  />
                  <button
                    type="button"
                    disabled={!newCustomPurposeDraft.trim()}
                    onClick={() => handleSaveCustomPurpose(newCustomPurposeDraft)}
                    className="h-10 rounded-xl bg-[#5b4ce6] px-4 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
                  >
                    Add
                  </button>
                </div>
                {purposeError && (
                  <p className="text-[11px] font-medium text-rose-600">
                    {purposeError}
                  </p>
                )}
              </div>
            )}
          </div>
        }
      >
        {filteredPurposes.map((item) => (
          <div
            key={item.id ?? item.label}
            className="flex items-center gap-1 rounded-xl border border-[#e8e1d5] bg-white px-3 py-2"
          >
            {editingPurposeId === item.id ? (
              <div className="flex flex-1 items-center gap-1.5">
                <input
                  type="text"
                  value={editingPurposeDraft}
                  onChange={(e) => setEditingPurposeDraft(e.target.value)}
                  className="h-8 flex-1 rounded-lg border border-[#e5ded2] px-2 text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    renameCustomPurposeForWorkspace(
                      targetWorkspaceId,
                      item.id!,
                      editingPurposeDraft,
                    );
                    setCustomPurposesVersion((v) => v + 1);
                    setEditingPurposeId(null);
                  }}
                  className="rounded-lg bg-[#5b4ce6] px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                >
                  Save
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setPurpose(item.label);
                    setPurposeSheetOpen(false);
                  }}
                  className="flex flex-1 items-center justify-between text-left text-xs font-medium text-[#191a17] cursor-pointer"
                >
                  <span className="truncate">{item.label}</span>
                  {purpose.toLowerCase() === item.label.toLowerCase() && (
                    <Check className="h-4 w-4 text-[#5b4ce6]" />
                  )}
                </button>
                {item.isCustom && item.id && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Edit ${item.label}`}
                      onClick={() => {
                        setEditingPurposeId(item.id!);
                        setEditingPurposeDraft(item.label);
                      }}
                      className="rounded p-1 text-[#7c7569] hover:text-[#191a17] cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${item.label}`}
                      onClick={() => {
                        deleteCustomPurposeForWorkspace(
                          targetWorkspaceId,
                          item.id!,
                        );
                        setCustomPurposesVersion((v) => v + 1);
                      }}
                      className="rounded p-1 text-[#7c7569] hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        ))}
      </BizFlowBottomSheet>
    </form>
  );
}
