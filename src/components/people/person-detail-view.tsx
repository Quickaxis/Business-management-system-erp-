"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  IndianRupee,
  Link2,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Paperclip,
  Phone,
  Plus,
  QrCode,
  StickyNote,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useWorkspace } from "@/context/workspace-context";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { WorkspaceDestinationField } from "@/components/workspace/workspace-destination-field";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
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
  addPersonUpiAction,
  createNoteAction,
  linkPersonToWorkspaceAction,
  recordTransactionAction,
  updatePersonAction,
  updatePersonUpiAction,
} from "@/lib/actions/business-actions";
import {
  buildDirectPersonUpiIntent,
  buildUpiPaymentUri,
} from "@/lib/finance/upi";
import { formatCurrency } from "@/lib/format";
import {
  getTransactionStatusBadgeVariant,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  PAYMENT_METHODS,
  PERSON_ROLE_LABELS,
  PERSON_ROLES,
} from "@/lib/validation/business-constants";
import type {
  DocumentMetadataRecord,
  LeadRecord,
  NoteRecord,
  ObligationRecord,
  PaymentMethod,
  PersonRecord,
  PersonRole,
  PersonUpiRecord,
  PersonWorkspaceFinancialBreakdown,
  TransactionRecord,
} from "@/types/workspace";

const ROLE_LABELS = PERSON_ROLE_LABELS;

const PaymentVoucherDialog = dynamic(
  () =>
    import("@/components/money/payment-voucher-dialog").then(
      (mod) => mod.PaymentVoucherDialog,
    ),
  { ssr: false },
);

function whatsappHref(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D+/g, "");
  if (!digits) return null;
  const withCountry = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${withCountry}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function PersonDetailView({
  person,
  transactions,
  obligations,
  leads,
  upiAccounts,
  notes,
  documents,
  workspaceBreakdown,
  schemaPending = false,
  errorMessage,
}: {
  person: PersonRecord;
  transactions: TransactionRecord[];
  obligations: ObligationRecord[];
  leads: LeadRecord[];
  upiAccounts: PersonUpiRecord[];
  notes: NoteRecord[];
  documents: DocumentMetadataRecord[];
  workspaceBreakdown: PersonWorkspaceFinancialBreakdown[];
  schemaPending?: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, r2Configured } = useWorkspace();
  const waUrl = whatsappHref(person.mobile);
  const hasLoadError = schemaPending || Boolean(errorMessage);

  // Payment History filters
  const [txWorkspaceFilter, setTxWorkspaceFilter] = React.useState("all");
  const [txFromDate, setTxFromDate] = React.useState("");
  const [txToDate, setTxToDate] = React.useState("");

  // Manage Associations modal
  const [assocOpen, setAssocOpen] = React.useState(false);
  const [assocWorkspaceId, setAssocWorkspaceId] = React.useState(
    person.workspaceId,
  );
  const [assocRoles, setAssocRoles] = React.useState<PersonRole[]>([]);
  const [assocNotes, setAssocNotes] = React.useState("");
  const [assocIsActive, setAssocIsActive] = React.useState(true);
  const [assocSaving, setAssocSaving] = React.useState(false);
  const [assocError, setAssocError] = React.useState<string | null>(null);

  // Edit UPI state
  const [editingUpi, setEditingUpi] = React.useState<PersonUpiRecord | null>(
    null,
  );
  const [upiDisplayName, setUpiDisplayName] = React.useState("");
  const [upiActive, setUpiActive] = React.useState(true);

  // Payment modal
  const [payOpen, setPayOpen] = React.useState(false);
  const [payWorkspaceId, setPayWorkspaceId] = React.useState(() =>
    activeWorkspace.kind === "consolidated"
      ? (person.associations.find((a) => a.isActive)?.workspaceId ?? "")
      : activeWorkspace.id,
  );
  const [payDirection, setPayDirection] = React.useState<"in" | "out">("out");
  const [amount, setAmount] = React.useState("");
  const [purpose, setPurpose] = React.useState("");
  const [category, setCategory] = React.useState("General");
  const [payMethod, setMethod] = React.useState<PaymentMethod>("upi");
  const [copiedUpi, setCopiedUpi] = React.useState(false);
  const [refNumber, setRefNumber] = React.useState("");
  const [txDate, setTxDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [payNotes, setPayNotes] = React.useState("");
  const [proofFile, setProofFile] = React.useState<File | null>(null);
  const [paySaving, setPaySaving] = React.useState(false);
  const [payError, setPayError] = React.useState<string | null>(null);
  const [recentOutTx, setRecentOutTx] =
    React.useState<TransactionRecord | null>(null);
  const [pendingApprovalBanner, setPendingApprovalBanner] = React.useState<{
    requestId?: string;
    requestNumber?: string;
    message: string;
  } | null>(null);
  const [voucherTx, setVoucherTx] = React.useState<TransactionRecord | null>(
    null,
  );

  // Separate Direct UPI Initiation state (never records a transaction automatically)
  const [directPayPrompt, setDirectPayPrompt] = React.useState<
    | {
        mode: "launch";
        uri: string;
        upiAccount: PersonUpiRecord;
        allActiveUpis: PersonUpiRecord[];
        launchFailed: boolean;
      }
    | {
        mode: "missing";
        workspaceId: string;
      }
    | null
  >(null);

  // Edit person modal
  const [editOpen, setEditOpen] = React.useState(false);
  const [fullName, setFullName] = React.useState(person.fullName);
  const [mobile, setMobile] = React.useState(person.mobile ?? "");
  const [altPhone, setAltPhone] = React.useState(person.alternatePhone ?? "");
  const [email, setEmail] = React.useState(person.email ?? "");
  const [city, setCity] = React.useState(person.city ?? "");
  const [address, setAddress] = React.useState(person.address ?? "");
  const [personNotes, setPersonNotes] = React.useState(person.notes ?? "");
  const [roles, setRoles] = React.useState<PersonRole[]>(person.roles);
  const [editSaving, setEditSaving] = React.useState(false);
  const [editError, setEditError] = React.useState<string | null>(null);

  // Note inline form
  const [noteOpen, setNoteOpen] = React.useState(false);
  const [noteContent, setNoteContent] = React.useState("");
  const [noteSaving, setNoteSaving] = React.useState(false);

  // UPI modal (optional management section)
  const [upiOpen, setUpiOpen] = React.useState(false);
  const [upiId, setUpiId] = React.useState("");
  const [upiLabel, setUpiLabel] = React.useState("");
  const [upiDefault, setUpiDefault] = React.useState(upiAccounts.length === 0);
  const [upiQrFile, setUpiQrFile] = React.useState<File | null>(null);
  const [upiSaving, setUpiSaving] = React.useState(false);
  const [upiError, setUpiError] = React.useState<string | null>(null);

  function launchUpiUri(uri: string): boolean {
    try {
      window.location.assign(uri);
      return true;
    } catch {
      return false;
    }
  }

  function handleDirectPay(overrideUpiAccount?: PersonUpiRecord) {
    const preferredWsId =
      activeWorkspace.kind !== "consolidated"
        ? activeWorkspace.id
        : person.associations[0]?.workspaceId ?? person.workspaceId;

    setCopiedUpi(false);
    const activeUpis = upiAccounts.filter((u) => u.isActive);

    if (overrideUpiAccount && overrideUpiAccount.isActive) {
      const uri = buildUpiPaymentUri({
        upiId: overrideUpiAccount.upiId,
        payeeName: overrideUpiAccount.displayName || person.fullName,
        currency: "INR",
      });
      if (uri) {
        const launched = launchUpiUri(uri);
        setDirectPayPrompt({
          mode: "launch",
          uri,
          upiAccount: overrideUpiAccount,
          allActiveUpis: activeUpis,
          launchFailed: !launched,
        });
        return;
      }
    }

    const intent = buildDirectPersonUpiIntent(
      { fullName: person.fullName, upiAccounts },
      preferredWsId,
    );
    if (!intent.ok) {
      setDirectPayPrompt({
        mode: "missing",
        workspaceId: preferredWsId,
      });
      return;
    }
    const launched = launchUpiUri(intent.uri);
    setDirectPayPrompt({
      mode: "launch",
      uri: intent.uri,
      upiAccount: intent.upiAccount,
      allActiveUpis: activeUpis.length > 0 ? activeUpis : [intent.upiAccount],
      launchFailed: !launched,
    });
  }

  function handleSelectDirectUpi(upiAccountId: string) {
    if (!directPayPrompt || directPayPrompt.mode !== "launch") return;
    const chosen = directPayPrompt.allActiveUpis.find(
      (u) => u.id === upiAccountId,
    );
    if (!chosen) return;
    const nextUri = buildUpiPaymentUri({
      upiId: chosen.upiId,
      payeeName: chosen.displayName || person.fullName,
      currency: "INR",
    });
    if (!nextUri) return;
    setCopiedUpi(false);
    setDirectPayPrompt({
      ...directPayPrompt,
      upiAccount: chosen,
      uri: nextUri,
      launchFailed: false,
    });
  }

  function resolveDefaultPayWorkspaceId(): string {
    const validIds = new Set<string>([
      person.workspaceId,
      ...person.associations.filter((a) => a.isActive).map((a) => a.workspaceId),
    ]);
    if (
      activeWorkspace.kind !== "consolidated" &&
      validIds.has(activeWorkspace.id)
    ) {
      return activeWorkspace.id;
    }
    return (
      person.associations.find((a) => a.isActive)?.workspaceId ??
      person.workspaceId
    );
  }

  function openPaymentModal(direction: "in" | "out") {
    setPayDirection(direction);
    setPayWorkspaceId(resolveDefaultPayWorkspaceId());
    setPayError(null);
    setPayOpen(true);
  }

  async function handleSavePayment(e: React.FormEvent) {
    e.preventDefault();
    if (paySaving) return;
    if (!payWorkspaceId) {
      setPayError("Choose a company or Personal workspace before recording.");
      return;
    }
    setPaySaving(true);
    setPayError(null);
    const res = await recordTransactionAction({
      workspaceId: payWorkspaceId,
      direction: payDirection,
      amount: Number(amount),
      transactionDate: txDate,
      purpose: purpose.trim(),
      category:
        category.trim() ||
        (payDirection === "in" ? "Customer Payment" : "Vendor Payment"),
      paymentMethod: payMethod,
      referenceNumber: refNumber.trim() || undefined,
      status: "recorded",
      notes: payNotes.trim() || undefined,
      personId: person.id,
    });
    if (res.status === "error" || !res.data) {
      setPaySaving(false);
      setPayError(res.message ?? "Unable to save payment.");
      return;
    }
    if (res.data.pendingApproval) {
      setPaySaving(false);
      setAmount("");
      setPurpose("");
      setRefNumber("");
      setPayNotes("");
      setProofFile(null);
      setPayOpen(false);
      setPendingApprovalBanner({
        requestId: res.data.approvalRequestId,
        requestNumber: res.data.requestNumber,
        message:
          res.message ??
          `Submitted ${res.data.requestNumber ?? "payment"} for maker-checker approval.`,
      });
      invalidateModulesForDomain("approval");
      window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
      router.refresh();
      return;
    }
    const targetWs = workspaces.find((w) => w.id === payWorkspaceId);
    const savedTxRecord: TransactionRecord = {
      id: res.data.id,
      workspaceId: payWorkspaceId,
      workspaceName: targetWs?.name ?? "Workspace",
      workspaceKind: targetWs?.kind === "personal" ? "personal" : "company",
      personId: person.id,
      personName: person.fullName,
      projectId: null,
      projectName: null,
      obligationId: null,
      direction: payDirection,
      amount: Number(amount),
      currency: "INR",
      transactionDate: new Date(txDate).toISOString(),
      purpose: purpose.trim(),
      category:
        category.trim() ||
        (payDirection === "in" ? "Customer Payment" : "Vendor Payment"),
      paymentMethod: payMethod,
      referenceNumber: refNumber.trim() || null,
      status: "recorded",
      notes: payNotes.trim() || null,
      createdAt: new Date().toISOString(),
    };

    if (proofFile && r2Configured && res.data?.id) {
      const up = await uploadDocumentToR2Client({
        workspaceId: payWorkspaceId,
        category: "payment_proofs",
        title: `Proof: ${purpose}`,
        file: proofFile,
        personId: person.id,
        transactionId: res.data.id,
      });
      if (!up.ok) {
        if (payDirection === "out") {
          setRecentOutTx(savedTxRecord);
        }
        setPaySaving(false);
        setPayError(`Payment saved, but proof upload failed: ${up.error}`);
        invalidateModulesForDomain("transaction");
        router.refresh();
        return;
      }
      savedTxRecord.status = "proof_attached";
    }
    if (payDirection === "out") {
      setRecentOutTx(savedTxRecord);
    }
    setPaySaving(false);
    setAmount("");
    setPurpose("");
    setRefNumber("");
    setPayNotes("");
    setProofFile(null);
    setPayOpen(false);
    invalidateModulesForDomain("transaction");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    router.refresh();
  }

  async function handleDownloadDoc(docId: string) {
    const res = await fetch("/api/documents/download-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentId: docId }),
    });
    const data = await res.json();
    if (res.ok && data.downloadUrl) {
      window.open(data.downloadUrl, "_blank", "noopener,noreferrer");
    }
  }

  async function handleUpdatePerson(e: React.FormEvent) {
    e.preventDefault();
    setEditSaving(true);
    setEditError(null);
    const res = await updatePersonAction({
      personId: person.id,
      workspaceId: person.workspaceId,
      fullName,
      mobile,
      alternatePhone: altPhone,
      email,
      roles,
      city,
      address,
      notes: personNotes,
      tags: person.tags,
    });
    setEditSaving(false);
    if (res.status === "error") {
      setEditError(res.message ?? "Unable to update contact.");
      return;
    }
    setEditOpen(false);
    invalidateModulesForDomain("person");
    router.refresh();
  }

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!noteContent.trim()) return;
    setNoteSaving(true);
    await createNoteAction({
      workspaceId: person.workspaceId,
      content: noteContent,
      personId: person.id,
    });
    setNoteSaving(false);
    setNoteContent("");
    setNoteOpen(false);
    invalidateModulesForDomain("document");
    router.refresh();
  }

  async function handleAddUpi(e: React.FormEvent) {
    e.preventDefault();
    if (upiSaving) return;
    setUpiSaving(true);
    setUpiError(null);

    const targetWsId = editingUpi?.workspaceId ?? person.workspaceId;
    let uploadedQrDocId: string | undefined = editingUpi?.qrDocumentId ?? undefined;

    if (upiQrFile && r2Configured) {
      const qrUpload = await uploadDocumentToR2Client({
        workspaceId: targetWsId,
        category: "other",
        title: `UPI QR: ${upiId.trim()}`,
        file: upiQrFile,
        personId: person.id,
      });
      if (!qrUpload.ok || !qrUpload.documentId) {
        setUpiSaving(false);
        setUpiError(qrUpload.error ?? "Unable to upload UPI QR image.");
        return;
      }
      uploadedQrDocId = qrUpload.documentId;
    }

    const res = editingUpi
      ? await updatePersonUpiAction({
          upiAccountId: editingUpi.id,
          workspaceId: editingUpi.workspaceId,
          personId: person.id,
          upiId,
          displayName: upiDisplayName,
          label: upiLabel,
          isDefault: upiDefault,
          isActive: upiActive,
          qrDocumentId: uploadedQrDocId,
        })
      : await addPersonUpiAction({
          workspaceId: targetWsId,
          personId: person.id,
          upiId,
          displayName: upiDisplayName,
          label: upiLabel,
          isDefault: upiDefault,
          isActive: true,
          qrDocumentId: uploadedQrDocId,
        });
    setUpiSaving(false);
    if (res.status === "error") {
      setUpiError(res.message ?? "Unable to save UPI ID.");
      return;
    }
    setEditingUpi(null);
    setUpiId("");
    setUpiDisplayName("");
    setUpiLabel("");
    setUpiDefault(false);
    setUpiActive(true);
    setUpiQrFile(null);
    setUpiOpen(false);
    invalidateModulesForDomain("upi");
    router.refresh();
  }

  async function handleSaveAssociation(e: React.FormEvent) {
    e.preventDefault();
    if (assocSaving || !assocWorkspaceId) return;
    setAssocSaving(true);
    setAssocError(null);
    const res = await linkPersonToWorkspaceAction({
      personId: person.id,
      workspaceId: assocWorkspaceId,
      roles: assocRoles,
      companyNotes: assocNotes,
      isActive: assocIsActive,
    });
    setAssocSaving(false);
    if (res.status === "error") {
      setAssocError(res.message ?? "Unable to save company association.");
      return;
    }
    setAssocOpen(false);
    invalidateModulesForDomain("person");
    router.refresh();
  }

  async function handleQuickToggleUpiDefault(u: PersonUpiRecord) {
    await updatePersonUpiAction({
      upiAccountId: u.id,
      workspaceId: u.workspaceId,
      personId: person.id,
      upiId: u.upiId,
      displayName: u.displayName ?? "",
      label: u.label ?? "",
      isDefault: true,
      isActive: true,
    });
    invalidateModulesForDomain("upi");
    router.refresh();
  }

  async function handleQuickToggleUpiActive(u: PersonUpiRecord) {
    await updatePersonUpiAction({
      upiAccountId: u.id,
      workspaceId: u.workspaceId,
      personId: person.id,
      upiId: u.upiId,
      displayName: u.displayName ?? "",
      label: u.label ?? "",
      isDefault: u.isActive ? false : u.isDefault,
      isActive: !u.isActive,
    });
    invalidateModulesForDomain("upi");
    router.refresh();
  }

  const filteredTransactions = React.useMemo(() => {
    return transactions.filter((tx) => {
      if (txWorkspaceFilter !== "all" && tx.workspaceId !== txWorkspaceFilter) {
        return false;
      }
      const txDay = tx.transactionDate.slice(0, 10);
      if (txFromDate && txDay < txFromDate) return false;
      if (txToDate && txDay > txToDate) return false;
      return true;
    });
  }, [transactions, txWorkspaceFilter, txFromDate, txToDate]);

  const filteredTotals = React.useMemo(() => {
    let received = 0;
    let paid = 0;
    for (const tx of filteredTransactions) {
      if (tx.status === "cancelled" || tx.status === "pending" || tx.status === "initiated") {
        continue;
      }
      if (tx.direction === "in") received += tx.amount;
      else paid += tx.amount;
    }
    return { received, paid, net: received - paid };
  }, [filteredTransactions]);

  const selectableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const netAmount = person.totalReceived - person.totalPaid;

  const activityTimeline = React.useMemo(() => {
    const events: {
      id: string;
      date: string;
      title: string;
      meta: string;
    }[] = [];

    for (const tx of transactions) {
      events.push({
        id: `tx-${tx.id}`,
        date: tx.transactionDate,
        title: `${tx.direction === "in" ? "Money In" : "Money Out"}: ${tx.purpose}`,
        meta: `${formatCurrency(tx.amount)} · ${tx.paymentMethod.replace("_", " ").toUpperCase()} · ${tx.workspaceName}`,
      });
    }
    for (const n of notes) {
      events.push({
        id: `note-${n.id}`,
        date: n.createdAt,
        title: n.title ? `Note: ${n.title}` : "Note added",
        meta: `${n.content.slice(0, 80)}${n.content.length > 80 ? "..." : ""} · ${n.workspaceName}`,
      });
    }
    for (const ob of obligations) {
      events.push({
        id: `ob-${ob.id}`,
        date: ob.createdAt,
        title: `${ob.direction === "receivable" ? "Receivable" : "Payable"}: ${ob.title}`,
        meta: `${formatCurrency(ob.expectedAmount)} · ${ob.status} · ${ob.workspaceName}`,
      });
    }
    for (const l of leads) {
      events.push({
        id: `lead-${l.id}`,
        date: l.createdAt,
        title: `Lead: ${l.leadName}`,
        meta: `Stage: ${l.stage} · ${l.workspaceName}`,
      });
    }
    for (const d of documents) {
      events.push({
        id: `doc-${d.id}`,
        date: d.createdAt,
        title: `Document: ${d.title}`,
        meta: `${d.category.replace("_", " ")} · ${d.workspaceName}`,
      });
    }
    for (const u of upiAccounts) {
      events.push({
        id: `upi-${u.id}`,
        date: u.createdAt,
        title: `UPI ${u.isActive ? "saved" : "archived"}: ${u.upiId}`,
        meta: [u.displayName, u.label, "Unverified"].filter(Boolean).join(" · "),
      });
    }
    for (const a of person.associations) {
      events.push({
        id: `assoc-${a.workspaceId}`,
        date: a.associatedAt,
        title: `Associated with ${a.workspaceName}`,
        meta: a.isActive ? "Active link" : "Inactive link",
      });
    }

    return events
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 20);
  }, [
    transactions,
    notes,
    obligations,
    leads,
    documents,
    upiAccounts,
    person.associations,
  ]);

  return (
    <div className="space-y-5">
      {/* Breadcrumb & Actions */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link
            href="/people"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            People Directory
          </Link>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              {person.fullName}
            </h1>
            {(person.associations.length > 0
              ? person.associations
              : [{ workspaceId: person.workspaceId, workspaceName: person.workspaceName }]
            ).map((a) => (
              <Badge key={a.workspaceId} variant="outline">
                {a.workspaceName}
              </Badge>
            ))}
            {person.roles.map((r) => (
              <Badge key={r} variant="pink">
                {ROLE_LABELS[r]}
              </Badge>
            ))}
          </div>
          {(person.businessName || person.gstin) && (
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              {[person.businessName, person.gstin ? `GSTIN: ${person.gstin}` : null]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {person.mobile && (
            <a
              href={`tel:${person.mobile}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <Phone className="h-3.5 w-3.5" />
              Call
            </a>
          )}
          {waUrl && (
            <a
              href={waUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <MessageCircle className="h-3.5 w-3.5 text-[var(--money-in-accent)]" />
              WhatsApp
            </a>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setNoteOpen(true)}
          >
            <StickyNote className="h-3.5 w-3.5" />
            Add Note
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const firstAssoc = person.associations[0];
              setAssocWorkspaceId(firstAssoc?.workspaceId ?? person.workspaceId);
              setAssocRoles(firstAssoc?.roles ?? person.roles);
              setAssocNotes(firstAssoc?.companyNotes ?? "");
              setAssocIsActive(firstAssoc?.isActive ?? true);
              setAssocError(null);
              setAssocOpen(true);
            }}
          >
            <Link2 className="h-3.5 w-3.5" />
            Companies
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setEditOpen(true)}
          >
            <Edit3 className="h-3.5 w-3.5" />
            Edit
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => handleDirectPay()}
          >
            <IndianRupee className="h-3.5 w-3.5" />
            Pay
          </Button>
          <Button
            size="sm"
            onClick={() => openPaymentModal("out")}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Payment
          </Button>
        </div>
      </div>

      {hasLoadError && (
        <SchemaPendingNotice
          moduleName="Contact Profile"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Financial Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card tone="sage" className="p-4">
          <div className="text-xs font-medium text-[var(--money-in-text)]/80">
            Actual Received
          </div>
          <div className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--money-in-text)]">
            {formatCurrency(person.totalReceived)}
          </div>
          {person.pendingReceived > 0 && (
            <div className="mt-1 text-[11px] font-medium text-[var(--pending-text)] tabular-nums">
              Pending in: {formatCurrency(person.pendingReceived)}
            </div>
          )}
        </Card>
        <Card tone="coral" className="p-4">
          <div className="text-xs font-medium text-[var(--money-out-text)]/80">
            Actual Paid
          </div>
          <div className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--money-out-text)]">
            {formatCurrency(person.totalPaid)}
          </div>
          {person.pendingPaid > 0 && (
            <div className="mt-1 text-[11px] font-medium text-[var(--pending-text)] tabular-nums">
              Pending out: {formatCurrency(person.pendingPaid)}
            </div>
          )}
        </Card>
        <Card tone="blue" className="p-4">
          <div className="text-xs font-medium text-[var(--net-text)]/80">
            Net Cash Flow
          </div>
          <div className="mt-1.5 text-lg font-semibold tabular-nums text-[var(--net-text)]">
            {formatCurrency(netAmount)}
          </div>
        </Card>
        <Card tone="pink" className="p-4">
          <div className="text-xs font-medium text-[#6E2E4E]/80">
            Last Settled Payment
          </div>
          <div className="mt-1.5 text-sm font-semibold text-[#6E2E4E]">
            {formatDate(person.lastTransactionAt)}
          </div>
        </Card>
      </div>

      {/* Company-wise & Personal Breakdown */}
      {workspaceBreakdown.length > 0 && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Company-wise & Personal Breakdown</CardTitle>
              <CardDescription>
                Completed cash flow by workspace (excludes pending & cancelled)
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="pt-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {workspaceBreakdown.map((wb) => (
                <div
                  key={wb.workspaceId}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 p-3 text-xs space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
                      {wb.workspaceKind === "personal" ? (
                        <Lock className="h-3.5 w-3.5 text-[var(--net-accent)]" />
                      ) : (
                        <Building2 className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                      )}
                      {wb.workspaceName}
                    </span>
                    <Badge variant="neutral">{wb.txCount} tx</Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-2 tabular-nums">
                    <div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        Received
                      </div>
                      <div className="font-semibold text-[var(--money-in-text)]">
                        {formatCurrency(wb.totalReceived)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--muted-foreground)]">
                        Paid
                      </div>
                      <div className="font-semibold text-[var(--money-out-text)]">
                        {formatCurrency(wb.totalPaid)}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Contact Info & UPI Details */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <CardTitle>Contact Details</CardTitle>
          </CardHeader>
          <CardContent className="pt-4 space-y-2.5 text-xs">
            <div className="flex items-center gap-2 text-[var(--foreground)]">
              <Phone className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              <span className="tabular-nums">
                {person.mobile ?? "No primary mobile"}
              </span>
            </div>
            {person.alternatePhone && (
              <div className="flex items-center gap-2 text-[var(--foreground)]">
                <Phone className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                <span className="tabular-nums">
                  Alt: {person.alternatePhone}
                </span>
              </div>
            )}
            {person.email && (
              <div className="flex items-center gap-2 text-[var(--foreground)]">
                <Mail className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                <span>{person.email}</span>
              </div>
            )}
            {(person.city || person.address) && (
              <div className="flex items-start gap-2 text-[var(--foreground)]">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                <span>
                  {[person.address, person.city].filter(Boolean).join(", ")}
                </span>
              </div>
            )}
            {person.notes && (
              <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-2.5 text-[var(--foreground)] leading-relaxed">
                {person.notes}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Optional UPI Accounts */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>UPI Accounts (Optional)</CardTitle>
                <Badge variant="neutral" className="text-[10px]">
                  User-recorded · Unverified
                </Badge>
              </div>
              <CardDescription>
                Optional shortcuts for Direct Pay. Never required for Money In, Money Out, or cash/bank transactions.
              </CardDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setEditingUpi(null);
                setUpiId("");
                setUpiDisplayName("");
                setUpiLabel("");
                setUpiDefault(upiAccounts.every((u) => !u.isDefault));
                setUpiActive(true);
                setUpiQrFile(null);
                setUpiError(null);
                setUpiOpen(true);
              }}
            >
              <QrCode className="h-3.5 w-3.5" />
              Add UPI ID
            </Button>
          </CardHeader>
          <CardContent className="pt-4">
            {upiAccounts.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--muted-foreground)]">
                No optional UPI IDs saved for {person.fullName}. You can still record payments normally at any time.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {upiAccounts.map((u) => (
                  <div
                    key={u.id}
                    className={cn(
                      "flex flex-col justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 px-3 py-2.5 text-xs",
                      !u.isActive && "opacity-65",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-mono font-medium text-[var(--foreground)]">
                          {u.upiId}
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {[u.displayName, u.label ?? "UPI"]
                            .filter(Boolean)
                            .join(" · ")}{" "}
                          · Added {formatDate(u.createdAt)}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                        {u.isDefault && u.isActive && (
                          <Badge variant="info">Preferred</Badge>
                        )}
                        {!u.isActive && <Badge variant="neutral">Archived</Badge>}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]/60 pt-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2.5">
                        {u.isActive && (
                          <button
                            type="button"
                            onClick={() => handleDirectPay(u)}
                            className="inline-flex items-center gap-0.5 font-semibold text-[var(--foreground)] hover:underline cursor-pointer"
                          >
                            <IndianRupee className="h-3 w-3" />
                            Pay
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingUpi(u);
                            setUpiId(u.upiId);
                            setUpiDisplayName(u.displayName ?? "");
                            setUpiLabel(u.label ?? "");
                            setUpiDefault(u.isDefault);
                            setUpiActive(u.isActive);
                            setUpiQrFile(null);
                            setUpiError(null);
                            setUpiOpen(true);
                          }}
                          className="font-medium text-[var(--foreground)] hover:underline cursor-pointer"
                        >
                          Edit
                        </button>
                        {!u.isDefault && u.isActive && (
                          <button
                            type="button"
                            onClick={() => handleQuickToggleUpiDefault(u)}
                            className="font-medium text-[var(--net-text)] hover:underline cursor-pointer"
                          >
                            Set Preferred
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleQuickToggleUpiActive(u)}
                          className="font-medium text-[var(--muted-foreground)] hover:underline cursor-pointer"
                        >
                          {u.isActive ? "Archive" : "Restore"}
                        </button>
                        {u.qrDocumentId && (
                          <button
                            type="button"
                            onClick={() => handleDownloadDoc(u.qrDocumentId!)}
                            className="inline-flex items-center gap-0.5 font-medium text-[var(--net-text)] hover:underline cursor-pointer"
                          >
                            <QrCode className="h-3 w-3" />
                            View QR
                          </button>
                        )}
                      </div>
                      <span className="text-[10px] text-[var(--muted-foreground)]">
                        Unverified
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Payment History */}
      <Card>
        <CardHeader className="flex flex-col gap-3 border-b border-[var(--border)] pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Payment History</CardTitle>
            <CardDescription>
              Filterable across {person.fullName}&apos;s associated workspaces
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by workspace"
              value={txWorkspaceFilter}
              onChange={(e) => setTxWorkspaceFilter(e.target.value)}
              className={cn(SELECT_CONTROL_CLASS, "w-40")}
            >
              <option value="all">All workspaces</option>
              {workspaceBreakdown.map((wb) => (
                <option key={wb.workspaceId} value={wb.workspaceId}>
                  {wb.workspaceName}
                </option>
              ))}
            </select>
            <Input
              type="date"
              aria-label="From date"
              value={txFromDate}
              onChange={(e) => setTxFromDate(e.target.value)}
              className="w-36"
            />
            <Input
              type="date"
              aria-label="To date"
              value={txToDate}
              onChange={(e) => setTxToDate(e.target.value)}
              className="w-36"
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => openPaymentModal("in")}
            >
              <ArrowDownLeft className="h-3.5 w-3.5 text-[var(--money-in-accent)]" />
              Money In
            </Button>
            <Button
              size="sm"
              onClick={() => openPaymentModal("out")}
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
              Money Out
            </Button>
          </div>
        </CardHeader>
        <CardContent className="pt-3">
          {filteredTransactions.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/50 px-3 py-2 text-[11px]">
              <span className="font-medium text-[var(--muted-foreground)]">
                Showing {filteredTransactions.length}{" "}
                {filteredTransactions.length === 1 ? "entry" : "entries"} (settled)
              </span>
              <div className="flex flex-wrap items-center gap-3 tabular-nums font-semibold">
                <span className="text-[var(--money-in-text)]">
                  Received: {formatCurrency(filteredTotals.received)}
                </span>
                <span className="text-[var(--money-out-text)]">
                  Paid: {formatCurrency(filteredTotals.paid)}
                </span>
                <span className="text-[var(--foreground)]">
                  Net: {filteredTotals.net >= 0 ? "+" : ""}
                  {formatCurrency(filteredTotals.net)}
                </span>
              </div>
            </div>
          )}
          {pendingApprovalBanner && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3 py-2 text-xs text-[var(--pending-text)]">
              <span>
                <strong className="font-semibold">
                  Pending Approval{" "}
                  {pendingApprovalBanner.requestNumber
                    ? `(${pendingApprovalBanner.requestNumber})`
                    : ""}
                  :
                </strong>{" "}
                {pendingApprovalBanner.message}
              </span>
              <div className="flex items-center gap-2">
                {pendingApprovalBanner.requestId && (
                  <Link
                    href={`/approvals/${pendingApprovalBanner.requestId}`}
                    className="font-semibold underline underline-offset-2"
                  >
                    Open Request
                  </Link>
                )}
                <button
                  type="button"
                  aria-label="Dismiss approval notice"
                  onClick={() => setPendingApprovalBanner(null)}
                  className="rounded p-1 hover:bg-black/5 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          {recentOutTx && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
              <span>
                <strong className="font-semibold">Money Out saved:</strong>{" "}
                {recentOutTx.purpose} ({formatCurrency(recentOutTx.amount)})
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setVoucherTx(recentOutTx)}
                >
                  <FileText className="h-3.5 w-3.5" />
                  Generate Payment Voucher
                </Button>
                <button
                  type="button"
                  aria-label="Dismiss payment voucher notice"
                  onClick={() => setRecentOutTx(null)}
                  className="rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          <div className="divide-y divide-[var(--border)]">
          {filteredTransactions.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--muted-foreground)]">
              {hasLoadError
                ? errorMessage ??
                  "Could not load payment history from the database."
                : `No payments match the selected filters for ${person.fullName}.`}
            </p>
          ) : (
            filteredTransactions.map((tx) => (
              <div
                key={tx.id}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link
                      href={`/money/${tx.id}`}
                      className="truncate text-xs font-semibold text-[var(--foreground)] hover:text-[var(--net-text)] hover:underline"
                    >
                      {tx.purpose}
                    </Link>
                    <Badge
                      variant={
                        tx.direction === "in" ? "positive" : "negative"
                      }
                      className="text-[10px]"
                    >
                      {tx.direction === "in" ? "Money In" : "Money Out"}
                    </Badge>
                    <Badge
                      variant={
                        tx.workspaceKind === "personal" ? "info" : "neutral"
                      }
                      className="text-[10px]"
                    >
                      {tx.workspaceKind === "personal" ? (
                        <Lock className="mr-1 h-2.5 w-2.5" />
                      ) : (
                        <Building2 className="mr-1 h-2.5 w-2.5" />
                      )}
                      {tx.workspaceName}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    {formatDate(tx.transactionDate)} ·{" "}
                    {tx.paymentMethod.replace("_", " ").toUpperCase()} ·{" "}
                    {tx.category}
                    {tx.projectName ? ` · ${tx.projectName}` : ""}
                    {tx.referenceNumber ? ` · Ref: ${tx.referenceNumber}` : ""}
                  </div>
                  {tx.notes && (
                    <p className="text-[11px] text-[var(--muted-foreground)] line-clamp-2 whitespace-pre-wrap">
                      {tx.notes}
                    </p>
                  )}
                  {tx.documents && tx.documents.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {tx.documents.map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => handleDownloadDoc(doc.id)}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--foreground)] hover:bg-[var(--surface)] cursor-pointer"
                        >
                          <Paperclip className="h-2.5 w-2.5" />
                          <span className="max-w-[140px] truncate">
                            {doc.title || doc.fileName}
                          </span>
                          <Download className="h-2.5 w-2.5 text-[var(--muted-foreground)]" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="shrink-0 text-right">
                  <div
                    className={cn(
                      "text-xs font-semibold tabular-nums",
                      tx.direction === "in"
                        ? "text-[var(--money-in-text)]"
                        : "text-[var(--money-out-text)]",
                    )}
                  >
                    {tx.direction === "in" ? "+" : "-"}
                    {formatCurrency(tx.amount)}
                  </div>
                  <div className="mt-0.5 flex items-center justify-end gap-1.5">
                    <Badge
                      variant={getTransactionStatusBadgeVariant(tx.status)}
                      className="text-[10px]"
                    >
                      {tx.status.replace("_", " ")}
                    </Badge>
                    {tx.direction === "out" && (
                      <button
                        type="button"
                        onClick={() => setVoucherTx(tx)}
                        className="inline-flex items-center gap-0.5 rounded-[7px] border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                      >
                        <FileText className="h-2.5 w-2.5" />
                        Voucher
                      </button>
                    )}
                    <Link
                      href={`/money/${tx.id}`}
                      className="text-[10px] font-medium text-[var(--net-text)] hover:underline"
                    >
                      View
                    </Link>
                  </div>
                </div>
              </div>
            ))
          )}
          </div>
        </CardContent>
      </Card>

      {/* Notes, Obligations, Leads & Documents */}
      {(notes.length > 0 ||
        obligations.length > 0 ||
        leads.length > 0 ||
        documents.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {notes.length > 0 && (
            <Card>
              <CardHeader className="border-b border-[var(--border)] pb-3">
                <CardTitle>Notes</CardTitle>
              </CardHeader>
              <CardContent className="pt-3 space-y-2.5">
                {notes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-xl border border-[#F4C39B] bg-[#FCE6D2]/40 p-3 text-xs"
                  >
                    {n.title && (
                      <div className="font-semibold text-[var(--foreground)]">
                        {n.title}
                      </div>
                    )}
                    <p className="mt-1 text-[var(--foreground)] whitespace-pre-wrap">
                      {n.content}
                    </p>
                    <div className="mt-1.5 text-[10px] text-[var(--muted-foreground)]">
                      {formatDate(n.createdAt)}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {(leads.length > 0 || documents.length > 0 || obligations.length > 0) && (
            <Card>
              <CardHeader className="border-b border-[var(--border)] pb-3">
                <CardTitle>Linked Records</CardTitle>
              </CardHeader>
              <CardContent className="pt-3 space-y-2 text-xs">
                {obligations.map((ob) => (
                  <div
                    key={ob.id}
                    className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/50 p-2.5"
                  >
                    <span className="font-medium text-[var(--foreground)]">{ob.title}</span>
                    <Badge variant="warning">
                      Remaining: {formatCurrency(ob.remainingAmount)}
                    </Badge>
                  </div>
                ))}
                {leads.map((l) => (
                  <Link
                    key={l.id}
                    href={`/leads/${l.id}`}
                    className="flex items-center justify-between rounded-xl border border-[var(--border)] p-2.5 transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <span className="font-medium text-[var(--foreground)]">Lead: {l.leadName}</span>
                    <Badge variant="pink">{l.stage}</Badge>
                  </Link>
                ))}
                {documents.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] p-2.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--foreground)]">
                        {d.title}
                      </div>
                      <div className="text-[11px] text-[var(--muted-foreground)]">
                        {d.category.replace("_", " ")}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleDownloadDoc(d.id)}
                    >
                      <Download className="h-3.5 w-3.5" />
                      Open
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Activity History */}
      {activityTimeline.length > 0 && (
        <Card>
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <CardTitle>Activity History</CardTitle>
            <CardDescription>
              Chronological payments, notes, obligations, leads, documents, and profile updates
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)]">
            {activityTimeline.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-0.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-[var(--foreground)]">
                    {item.title}
                  </div>
                  <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                    {item.meta}
                  </div>
                </div>
                <div className="shrink-0 text-[11px] text-[var(--muted-foreground)] whitespace-nowrap">
                  {formatDate(item.date)}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Add Payment Modal */}
      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>
              {payDirection === "in"
                ? `Money In from ${person.fullName}`
                : `Money Out to ${person.fullName}`}
            </DialogTitle>
            <DialogDescription>
              Workspace: {person.workspaceName}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSavePayment} className="space-y-3.5 p-5 pt-4">
            <WorkspaceDestinationField
              id="person-detail-pay-workspace"
              label="Workspace *"
              value={payWorkspaceId}
              onChange={setPayWorkspaceId}
            />
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                variant={payDirection === "out" ? "default" : "outline"}
                onClick={() => setPayDirection("out")}
              >
                Money Out
              </Button>
              <Button
                type="button"
                size="sm"
                variant={payDirection === "in" ? "default" : "outline"}
                onClick={() => setPayDirection("in")}
              >
                Money In
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Amount (₹) *
                </label>
                <Input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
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
                placeholder="Reason for payment"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Method
                </label>
                <select
                  value={payMethod}
                  onChange={(e) => setMethod(e.target.value as PaymentMethod)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace("_", " ").toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Category
                </label>
                <Input
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Reference (optional)
              </label>
              <Input
                value={refNumber}
                onChange={(e) => setRefNumber(e.target.value)}
                placeholder="Enter transaction reference"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Notes
              </label>
              <Textarea
                rows={2}
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
              />
            </div>
            {r2Configured ? (
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Payment Proof (optional)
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
                Optional receipt/proof attachment activates once Cloudflare R2 storage is configured.
              </p>
            )}
            {payError && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {payError}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPayOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={paySaving}>
                {paySaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Record Payment
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Person Modal */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Edit Contact</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleUpdatePerson} className="space-y-3.5 p-5 pt-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Full name *
                </label>
                <Input
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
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
            <div className="flex flex-wrap gap-1.5">
              {PERSON_ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() =>
                    setRoles((prev) =>
                      prev.includes(r)
                        ? prev.filter((x) => x !== r)
                        : [...prev, r],
                    )
                  }
                  className={cn(
                    "rounded-[10px] border px-2 py-1 text-[11px] font-medium cursor-pointer transition-colors",
                    roles.includes(r)
                      ? "border-[#25231F] bg-[#25231F] text-[#FFFCF6]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)]",
                  )}
                >
                  {ROLE_LABELS[r]}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                placeholder="Alternate phone"
                value={altPhone}
                onChange={(e) => setAltPhone(e.target.value)}
              />
              <Input
                placeholder="Email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                placeholder="City"
                value={city}
                onChange={(e) => setCity(e.target.value)}
              />
              <Input
                placeholder="Address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </div>
            <Textarea
              rows={2}
              placeholder="Notes"
              value={personNotes}
              onChange={(e) => setPersonNotes(e.target.value)}
            />
            {editError && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {editError}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setEditOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={editSaving}>
                {editSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Note Modal */}
      <Dialog open={noteOpen} onOpenChange={setNoteOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Add Note for {person.fullName}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAddNote} className="space-y-3.5 p-5 pt-4">
            <Textarea
              rows={4}
              required
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="Write note..."
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setNoteOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={noteSaving}>
                {noteSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Note
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add / Edit UPI Modal */}
      <Dialog open={upiOpen} onOpenChange={setUpiOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>{editingUpi ? "Edit UPI Account" : "Add Optional UPI ID"}</DialogTitle>
            <DialogDescription>
              User-recorded and unverified UPI shortcut for {person.fullName}. Optional — never required for Money In or Money Out.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAddUpi} className="space-y-3.5 p-5 pt-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                UPI ID *
              </label>
              <Input
                required
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                placeholder="name@bank"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Beneficiary / Display Name
                </label>
                <Input
                  value={upiDisplayName}
                  onChange={(e) => setUpiDisplayName(e.target.value)}
                  placeholder="Account holder name"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Label
                </label>
                <Input
                  value={upiLabel}
                  onChange={(e) => setUpiLabel(e.target.value)}
                  placeholder="Primary, Office, Personal..."
                />
              </div>
            </div>
            {r2Configured ? (
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  UPI QR Image (optional)
                </label>
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,.pdf"
                  onChange={(e) => setUpiQrFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-[var(--muted-foreground)] file:mr-2 file:rounded-[10px] file:border file:border-[var(--border)] file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-[var(--foreground)]"
                />
                {editingUpi?.qrDocumentId && !upiQrFile && (
                  <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
                    Existing QR image attached. Choose a file above to replace it.
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Optional QR image upload activates once private R2 document storage is configured.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-xs text-[var(--foreground)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={upiDefault}
                  onChange={(e) => setUpiDefault(e.target.checked)}
                />
                Mark as Preferred
              </label>
              {editingUpi && (
                <label className="flex items-center gap-2 text-xs text-[var(--foreground)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={upiActive}
                    onChange={(e) => setUpiActive(e.target.checked)}
                  />
                  Active (uncheck to archive)
                </label>
              )}
            </div>
            {upiError && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {upiError}
              </p>
            )}
            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setUpiOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={upiSaving}>
                {upiSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {editingUpi ? "Update UPI" : "Save UPI ID"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Separate Direct UPI Initiation Dialog (never creates Money Out or marks paid/verified) */}
      <Dialog
        open={Boolean(directPayPrompt)}
        onOpenChange={(open) => {
          if (!open) {
            setDirectPayPrompt(null);
            setCopiedUpi(false);
          }
        }}
      >
        <DialogContent className="max-w-md">
          {directPayPrompt?.mode === "missing" ? (
            <>
              <DialogHeader className="border-b border-[var(--border)] pb-3">
                <DialogTitle className="flex items-center gap-2">
                  <QrCode className="h-4 w-4 text-[var(--muted-foreground)]" />
                  No Saved UPI ID for {person.fullName}
                </DialogTitle>
                <DialogDescription>
                  Saving a UPI ID is optional. Add one if you want to pay directly via a UPI app, or record cash/bank payments normally via Add Payment.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-wrap items-center justify-end gap-2 p-5 pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setDirectPayPrompt(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setDirectPayPrompt(null);
                    setEditingUpi(null);
                    setUpiId("");
                    setUpiDisplayName("");
                    setUpiLabel("");
                    setUpiDefault(upiAccounts.every((u) => !u.isDefault));
                    setUpiActive(true);
                    setUpiQrFile(null);
                    setUpiError(null);
                    setUpiOpen(true);
                  }}
                >
                  <QrCode className="h-3.5 w-3.5" />
                  Add UPI ID
                </Button>
              </div>
            </>
          ) : directPayPrompt?.mode === "launch" ? (
            <>
              <DialogHeader className="border-b border-[var(--border)] pb-3">
                <DialogTitle className="flex items-center gap-2">
                  <IndianRupee className="h-4 w-4 text-[var(--foreground)]" />
                  Pay {person.fullName} via UPI
                </DialogTitle>
                <DialogDescription>
                  User-recorded &amp; unverified UPI shortcut
                  {directPayPrompt.upiAccount.isDefault ? " (Preferred)" : ""}.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3.5 p-5 pt-4 text-xs">
                {directPayPrompt.allActiveUpis.length > 1 && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Saved UPI Account
                    </label>
                    <select
                      value={directPayPrompt.upiAccount.id}
                      onChange={(e) => handleSelectDirectUpi(e.target.value)}
                      className={SELECT_CONTROL_CLASS}
                    >
                      {directPayPrompt.allActiveUpis.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.upiId}
                          {u.displayName ? ` · ${u.displayName}` : ""}
                          {u.label ? ` (${u.label})` : ""}
                          {u.isDefault ? " · Preferred" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)]/70 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      Recipient UPI ID
                    </div>
                    <div className="truncate font-mono text-sm font-semibold text-[var(--foreground)]">
                      {directPayPrompt.upiAccount.upiId}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(directPayPrompt.upiAccount.upiId)
                        .then(() => {
                          setCopiedUpi(true);
                          setTimeout(() => setCopiedUpi(false), 2000);
                        });
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedUpi ? "Copied" : "Copy UPI ID"}
                  </Button>
                </div>

                {directPayPrompt.launchFailed && (
                  <p className="rounded-[12px] border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3 py-2 text-[11px] text-[var(--pending-text)]">
                    Could not launch a UPI app automatically on this browser. Copy the UPI ID above to pay externally.
                  </p>
                )}

                <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                  Opening a UPI app never creates a Money Out transaction or marks any payment verified/completed. Record completed payments separately when ready.
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                  <a
                    href={directPayPrompt.uri}
                    className={buttonVariants({ size: "sm" })}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open UPI App
                  </a>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setDirectPayPrompt(null)}
                  >
                    Done
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Manage Company Associations Modal */}
      <Dialog open={assocOpen} onOpenChange={setAssocOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Manage Company Associations</DialogTitle>
            <DialogDescription>
              Link {person.fullName} to any company or Personal workspace with specific roles.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveAssociation} className="space-y-3.5 p-5 pt-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Workspace *
              </label>
              <select
                value={assocWorkspaceId}
                onChange={(e) => {
                  const wsId = e.target.value;
                  setAssocWorkspaceId(wsId);
                  const existing = person.associations.find(
                    (a) => a.workspaceId === wsId,
                  );
                  setAssocRoles(existing?.roles ?? []);
                  setAssocNotes(existing?.companyNotes ?? "");
                  setAssocIsActive(existing?.isActive ?? true);
                }}
                className={SELECT_CONTROL_CLASS}
              >
                {selectableWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs text-[var(--foreground)] cursor-pointer">
              <input
                type="checkbox"
                checked={assocIsActive}
                onChange={(e) => setAssocIsActive(e.target.checked)}
              />
              Active association (deactivating keeps all historical transactions)
            </label>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-[var(--foreground)]">
                Roles in this workspace
              </label>
              <div className="flex flex-wrap gap-1.5">
                {PERSON_ROLES.map((role) => {
                  const selected = assocRoles.includes(role);
                  return (
                    <button
                      key={role}
                      type="button"
                      onClick={() =>
                        setAssocRoles((prev) =>
                          prev.includes(role)
                            ? prev.filter((r) => r !== role)
                            : [...prev, role],
                        )
                      }
                      className={cn(
                        "rounded-full border px-2.5 py-1 text-[11px] font-medium cursor-pointer",
                        selected
                          ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)]",
                      )}
                    >
                      {ROLE_LABELS[role]}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Company-Specific Notes
              </label>
              <Textarea
                rows={2}
                value={assocNotes}
                onChange={(e) => setAssocNotes(e.target.value)}
                placeholder="Terms or notes for this company"
              />
            </div>
            {assocError && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {assocError}
              </p>
            )}
            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAssocOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={assocSaving}>
                {assocSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Association
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {voucherTx && (
        <PaymentVoucherDialog
          open={Boolean(voucherTx)}
          onClose={() => setVoucherTx(null)}
          transaction={voucherTx}
          savedDocuments={voucherTx.documents ?? []}
        />
      )}
    </div>
  );
}

