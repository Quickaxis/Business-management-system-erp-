"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Loader2,
  ScanLine,
  Share2,
  ShieldAlert,
  Sparkles,
  UploadCloud,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  resolveDefaultDestinationWorkspaceId,
  WorkspaceDestinationField,
} from "@/components/workspace/workspace-destination-field";
import {
  checkPaymentDuplicateAction,
  recordTransactionAction,
} from "@/lib/actions/business-actions";
import { getSafeClientActionError } from "@/lib/actions/action-error-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { prepareScreenshotForAiScan } from "@/lib/money/scan-image-client";
import type {
  DuplicateScanJobSummary,
  ScanDuplicateKind,
} from "@/lib/money/scan-duplicate-check";
import { useWorkspace } from "@/context/workspace-context";
import { shareFileWithSystemSheet, triggerBrowserFileDownload } from "@/lib/documents/share-utils";
import { toPaise } from "@/lib/finance/financial-rules";
import { combineIstDateAndTime } from "@/lib/date/payment-datetime";
import { buildBrandedTransactionPdf } from "@/lib/finance/voucher-client-builder";
import { normalizeProofBlobToPdfImage } from "@/lib/finance/voucher-image-client";
import { formatCurrency } from "@/lib/format";
import {
  ALLOWED_SCAN_IMAGE_MIME_TYPES,
  formatPaiseToRupeeInput,
  getLowConfidenceFields,
  MAX_SCAN_IMAGE_BYTES,
  normalizeExtractedDateForInput,
  type PaymentScreenshotExtraction,
} from "@/lib/money/scan-payment-schema";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
  PAYMENT_METHODS,
} from "@/lib/validation/business-constants";
import type {
  PaymentMethod,
  TransactionRecord,
  Workspace,
} from "@/types/workspace";

const METHOD_LABELS: Record<PaymentMethod, string> = {
  upi: "UPI",
  bank_transfer: "Bank Transfer",
  cash: "Cash",
  cheque: "Cheque",
  card: "Card",
  other: "Other",
};

interface DuplicateWarningState {
  duplicateKind?: ScanDuplicateKind;
  message?: string | null;
  duplicateTransaction: {
    id: string;
    purpose: string;
    amount: number;
    transactionDate: string;
    referenceNumber: string;
    direction: "in" | "out";
  } | null;
  duplicateDocument: {
    id: string;
    title: string;
    fileName: string;
  } | null;
  duplicateJob?: DuplicateScanJobSummary | null;
}

export function ScanPaymentModal({
  open,
  onClose,
  workspaces,
  activeWorkspace,
  r2Configured,
  people,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  r2Configured: boolean;
  people: {
    id: string;
    workspaceId: string;
    fullName: string;
    associatedWorkspaceIds: string[];
  }[];
  onSaved?: (tx: TransactionRecord) => void;
}) {
  const { user } = useWorkspace();
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const [step, setStep] = React.useState<"upload" | "review" | "saved">("upload");
  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState(() =>
    resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
  );
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [contentHash, setContentHash] = React.useState<string | null>(null);

  const [scanning, setScanning] = React.useState(false);
  const [scanError, setScanError] = React.useState<string | null>(null);
  const [extraction, setExtraction] =
    React.useState<PaymentScreenshotExtraction | null>(null);
  const [modelUsed, setModelUsed] = React.useState<string | null>(null);

  // Editable review fields
  const [direction, setDirection] = React.useState<"in" | "out">("out");
  const [directionNeedsChoice, setDirectionNeedsChoice] = React.useState(false);
  const [counterpartyName, setCounterpartyName] = React.useState("");
  const [counterpartyUpiId, setCounterpartyUpiId] = React.useState("");
  const [matchedPersonId, setMatchedPersonId] = React.useState("");
  const [amountInput, setAmountInput] = React.useState("");
  const [referenceNumber, setReferenceNumber] = React.useState("");
  const [transactionDate, setTransactionDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [transactionTime, setTransactionTime] = React.useState("");
  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethod>("upi");
  const [category, setCategory] = React.useState("Other");
  const [description, setDescription] = React.useState("");
  const [notes, setNotes] = React.useState("");

  const [duplicateWarning, setDuplicateWarning] =
    React.useState<DuplicateWarningState | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);

  // Post-save receipt / voucher PDF state
  const [savedTx, setSavedTx] = React.useState<TransactionRecord | null>(null);
  const [proofAttachedMsg, setProofAttachedMsg] = React.useState<string | null>(
    null,
  );
  const [generatedDoc, setGeneratedDoc] = React.useState<{
    file: File;
    objectUrl: string;
    docNumber: string;
    label: string;
    savedToVault?: boolean;
  } | null>(null);
  const [generatingPdf, setGeneratingPdf] = React.useState(false);
  const [pdfPreviewOpen, setPdfPreviewOpen] = React.useState(false);
  const [savingToVault, setSavingToVault] = React.useState(false);

  React.useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  React.useEffect(() => {
    return () => {
      if (generatedDoc?.objectUrl) URL.revokeObjectURL(generatedDoc.objectUrl);
    };
  }, [generatedDoc?.objectUrl]);

  // Run duplicate UTR / contentHash check whenever review fields change
  React.useEffect(() => {
    if (step !== "review" || !targetWorkspaceId) return;
    const ref = referenceNumber.trim();
    let cancelled = false;
    if (ref.length < 4 && !contentHash) {
      const clearTimer = setTimeout(() => {
        if (!cancelled) setDuplicateWarning(null);
      }, 0);
      return () => {
        cancelled = true;
        clearTimeout(clearTimer);
      };
    }

    const timer = setTimeout(() => {
      void (async () => {
        const res = await checkPaymentDuplicateAction({
          workspaceId: targetWorkspaceId,
          referenceNumber: ref || null,
          contentHash,
        });
        if (!cancelled && res.status === "success" && res.data) {
          setDuplicateWarning(res.data);
        }
      })();
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [step, targetWorkspaceId, referenceNumber, contentHash]);

  function handleFilePicked(file: File | null) {
    setScanError(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setSelectedFile(null);

    if (!file) return;
    const mime =
      file.type.toLowerCase() === "image/jpg"
        ? "image/jpeg"
        : file.type.toLowerCase();
    if (!ALLOWED_SCAN_IMAGE_MIME_TYPES.has(mime)) {
      setScanError("Please select a JPEG, PNG, or WEBP payment screenshot.");
      return;
    }
    if (file.size <= 0 || file.size > MAX_SCAN_IMAGE_BYTES) {
      setScanError("Screenshot must be between 1 byte and 10 MB.");
      return;
    }

    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  }

  async function handleExtract() {
    if (!selectedFile || !targetWorkspaceId || scanning) return;
    setScanning(true);
    setScanError(null);

    try {
      const scanFile = await prepareScreenshotForAiScan(selectedFile);
      const fd = new FormData();
      fd.set("file", scanFile);
      fd.set("workspaceId", targetWorkspaceId);

      const res = await fetch("/api/money/scan-payment", {
        method: "POST",
        body: fd,
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        model?: string;
        contentHash?: string;
        extraction?: PaymentScreenshotExtraction;
      };

      if (!res.ok || !json.ok || !json.extraction) {
        setScanError(
          json.error ?? "Unable to extract payment details from this screenshot.",
        );
        return;
      }

      const ext = json.extraction;
      setExtraction(ext);
      setModelUsed(json.model ?? null);
      setContentHash(json.contentHash ?? null);

      const isIn = ext.transaction_direction === "money_in";
      const isUnknownDir = ext.transaction_direction === "unknown";
      setDirection(isIn ? "in" : "out");
      setDirectionNeedsChoice(isUnknownDir);

      const partyName = isIn
        ? ext.payer_name || ext.receiver_name || ""
        : ext.receiver_name || ext.payer_name || "";
      const partyUpi = isIn
        ? ext.payer_upi_id || ""
        : ext.receiver_upi_id || "";

      setCounterpartyName(partyName);
      setCounterpartyUpiId(partyUpi);

      // Try fuzzy match with existing person in workspace
      const lowerParty = partyName.trim().toLowerCase();
      const matched = lowerParty
        ? people.find(
            (p) =>
              (p.workspaceId === targetWorkspaceId ||
                p.associatedWorkspaceIds.includes(targetWorkspaceId)) &&
              p.fullName.trim().toLowerCase() === lowerParty,
          )
        : undefined;
      setMatchedPersonId(matched?.id ?? "");

      setAmountInput(formatPaiseToRupeeInput(ext.amount_paise));
      setReferenceNumber(
        ext.bank_reference_number || ext.transaction_id || "",
      );
      setTransactionDate(
        normalizeExtractedDateForInput(ext.transaction_date) ||
          new Date().toISOString().slice(0, 10),
      );
      setTransactionTime(ext.transaction_time || "");
      setPaymentMethod(ext.payment_method ?? "upi");
      setCategory(isIn ? "Other Income" : "Other");
      setDescription(
        ext.description ||
          (partyName ? `${isIn ? "Received from" : "Paid to"} ${partyName}` : ""),
      );

      const noteParts: string[] = [];
      if (ext.payment_application) noteParts.push(`App: ${ext.payment_application}`);
      if (ext.bank_name) noteParts.push(`Bank: ${ext.bank_name}`);
      if (partyUpi) noteParts.push(`UPI: ${partyUpi}`);
      if (ext.transaction_id && ext.bank_reference_number && ext.transaction_id !== ext.bank_reference_number) {
        noteParts.push(`Txn ID: ${ext.transaction_id}`);
      }
      if (ext.transaction_time) noteParts.push(`Time: ${ext.transaction_time}`);
      setNotes(noteParts.join(" · "));

      setStep("review");
    } catch {
      setScanError("Network error while contacting AI payment scanner.");
    } finally {
      setScanning(false);
    }
  }

  async function handleConfirmAndSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !targetWorkspaceId) return;
    setSaveError(null);

    const parsedAmount = Number(amountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || toPaise(parsedAmount) <= 0) {
      setSaveError("Enter a valid positive INR amount.");
      return;
    }
    if (!description.trim()) {
      setSaveError("Enter a payment description / purpose.");
      return;
    }

    setSaving(true);
    try {
      const txNotes = [
        notes.trim(),
        counterpartyUpiId.trim() && !notes.includes(counterpartyUpiId.trim())
          ? `UPI ID: ${counterpartyUpiId.trim()}`
          : "",
        transactionTime.trim() && !notes.includes(transactionTime.trim())
          ? `Time: ${transactionTime.trim()}`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");

      const statusToSave =
        extraction?.status_shown_on_screenshot === "pending"
          ? ("pending" as const)
          : ("recorded" as const);

      const structuredTransactionDate = combineIstDateAndTime(
        transactionDate,
        transactionTime,
      );

      const res = await recordTransactionAction({
        workspaceId: targetWorkspaceId,
        direction,
        personId: matchedPersonId || null,
        newPersonName: !matchedPersonId && counterpartyName.trim() ? counterpartyName.trim() : null,
        amount: parsedAmount,
        transactionDate: structuredTransactionDate,
        purpose: description.trim(),
        category,
        paymentMethod,
        referenceNumber: referenceNumber.trim() || null,
        status: statusToSave,
        notes: txNotes || null,
      });

      if (res.status !== "success" || !res.data?.id) {
        setSaveError(res.message ?? "Unable to save transaction.");
        return;
      }

      const ws = workspaces.find((w) => w.id === targetWorkspaceId);
      const createdTx: TransactionRecord = {
        id: res.data.id,
        workspaceId: targetWorkspaceId,
        workspaceName: ws?.name ?? "Workspace",
        workspaceKind: ws?.kind === "company" ? "company" : "personal",
        personId: res.data.personId ?? (matchedPersonId || null),
        personName: counterpartyName.trim() || null,
        projectId: null,
        projectName: null,
        obligationId: null,
        direction,
        amount: parsedAmount,
        currency: "INR",
        transactionDate: structuredTransactionDate,
        purpose: description.trim(),
        category,
        paymentMethod,
        referenceNumber: referenceNumber.trim() || null,
        status: statusToSave,
        notes: txNotes || null,
        createdAt: new Date().toISOString(),
      };

      // Attach original screenshot as private payment proof
      if (selectedFile && r2Configured) {
        const up = await uploadDocumentToR2Client({
          workspaceId: targetWorkspaceId,
          category: "payment_proofs",
          title: `${direction === "in" ? "Receipt" : "Payment"} Proof — ${description.trim()}`,
          file: selectedFile,
          personId: createdTx.personId,
          transactionId: createdTx.id,
        });
        setProofAttachedMsg(
          up.ok
            ? up.duplicateOfExisting
              ? "Screenshot matched existing proof in private storage."
              : "Original screenshot attached as private payment proof."
            : `Transaction saved, but proof upload failed: ${up.error}`,
        );
      } else {
        setProofAttachedMsg("Transaction saved to Money ledger.");
      }

      invalidateModulesForDomain("transaction");
      invalidateModulesForDomain("document");
      setSavedTx(createdTx);
      onSaved?.(createdTx);
      setStep("saved");
    } catch (err) {
      const safe = getSafeClientActionError(
        err,
        "Unexpected error while saving transaction.",
      );
      setSaveError(safe.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleGenerateDocument() {
    if (!savedTx || generatingPdf) return;
    setGeneratingPdf(true);
    try {
      const proofImages = selectedFile
        ? [
            await normalizeProofBlobToPdfImage({
              blob: selectedFile,
              fileName: selectedFile.name,
              title: `${savedTx.direction === "in" ? "Receipt" : "Payment"} Screenshot`,
            }),
          ]
        : undefined;

      const out = await buildBrandedTransactionPdf({
        transaction: savedTx,
        workspaces,
        user,
        proofImages,
      });

      if (generatedDoc?.objectUrl) URL.revokeObjectURL(generatedDoc.objectUrl);
      setGeneratedDoc({
        file: out.file,
        objectUrl: URL.createObjectURL(out.file),
        docNumber: out.documentNumber,
        label: out.label,
      });
    } finally {
      setGeneratingPdf(false);
    }
  }

  async function handleSaveGeneratedToVault() {
    if (!generatedDoc || !savedTx || savingToVault || generatedDoc.savedToVault) {
      return;
    }
    setSavingToVault(true);
    try {
      const up = await uploadDocumentToR2Client({
        workspaceId: savedTx.workspaceId,
        category: "receipts",
        title: `${generatedDoc.label} ${generatedDoc.docNumber}`,
        file: generatedDoc.file,
        personId: savedTx.personId,
        transactionId: savedTx.id,
      });
      if (up.ok) {
        setGeneratedDoc((prev) => (prev ? { ...prev, savedToVault: true } : prev));
        invalidateModulesForDomain("document");
      }
    } finally {
      setSavingToVault(false);
    }
  }

  const categoryGroups =
    direction === "in" ? MONEY_IN_CATEGORY_GROUPS : MONEY_OUT_CATEGORY_GROUPS;
  const lowConfidenceFields = extraction ? getLowConfidenceFields(extraction) : [];
  const wsPeople = people.filter(
    (p) =>
      p.workspaceId === targetWorkspaceId ||
      p.associatedWorkspaceIds.includes(targetWorkspaceId),
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && !scanning && onClose()}>
      <DialogContent className="max-h-[92dvh] w-[calc(100vw-0.75rem)] max-w-3xl overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2">
            <ScanLine className="h-4 w-4 text-[var(--primary)]" />
            AI Payment Screenshot Scanner
          </DialogTitle>
          <DialogDescription>
            Upload a UPI or bank transfer screenshot to extract details with
            Gemini AI, review every field, and save after confirmation.
          </DialogDescription>
        </DialogHeader>

        {/* STEP 1: UPLOAD & EXTRACT */}
        {step === "upload" && (
          <div className="space-y-4">
            <WorkspaceDestinationField
              value={targetWorkspaceId}
              onChange={setTargetWorkspaceId}
              label="Destination Workspace *"
            />

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0] ?? null;
                handleFilePicked(file);
              }}
              className="flex flex-col items-center justify-center gap-2.5 rounded-2xl bg-[var(--surface-subtle)]/80 px-4 py-6 text-center"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                onChange={(e) => {
                  handleFilePicked(e.target.files?.[0] ?? null);
                  e.target.value = "";
                }}
                className="hidden"
              />
              {previewUrl && selectedFile ? (
                <div className="flex flex-col items-center gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={previewUrl}
                    alt="Payment screenshot preview"
                    className="max-h-56 w-auto rounded-xl object-contain shadow-xs"
                  />
                  <p className="text-xs font-medium text-[var(--foreground)]">
                    {selectedFile.name} (
                    {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB)
                  </p>
                </div>
              ) : (
                <>
                  <UploadCloud className="h-7 w-7 text-[var(--primary)]" />
                  <p className="text-xs font-semibold text-[var(--foreground)]">
                    Drag &amp; drop a UPI / payment screenshot here
                  </p>
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Supports JPEG, PNG, WEBP · Max 10 MB
                  </p>
                </>
              )}

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={scanning}
                onClick={() => fileInputRef.current?.click()}
              >
                {selectedFile ? "Choose Another Screenshot" : "Select Screenshot"}
              </Button>
            </div>

            {/* Free-tier & Consent Notice */}
            <div className="flex items-start gap-2.5 rounded-xl bg-[var(--pending-bg)]/70 px-3.5 py-2.5 text-[11px] leading-relaxed text-[var(--pending-text)]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <strong>AI Extraction &amp; Free-Tier Notice:</strong> Clicking
                &ldquo;Extract Details&rdquo; sends this image securely to Google
                Gemini API. Under Google&apos;s Free-tier terms, submitted content
                may be used by Google to improve products — use a Paid-tier
                `GEMINI_API_KEY` for real sensitive financial records, or use
                dummy/redacted screenshots for testing. Nothing is saved until you
                review and confirm.
              </div>
            </div>

            {scanError && (
              <div className="flex items-start gap-2 rounded-xl bg-[var(--money-out-bg)] px-3.5 py-2.5 text-xs text-[var(--money-out-text)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{scanError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={scanning}
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!selectedFile || !targetWorkspaceId || scanning}
                onClick={() => void handleExtract()}
              >
                {scanning ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Extracting with Gemini...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    Extract Details
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* STEP 2: REVIEW & CONFIRM */}
        {step === "review" && extraction && (
          <form onSubmit={handleConfirmAndSave} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
              {/* Left: Screenshot Preview + AI Diagnostics */}
              <div className="space-y-2.5 md:col-span-5">
                {previewUrl && (
                  <div className="overflow-hidden rounded-xl bg-[var(--surface-subtle)] p-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewUrl}
                      alt="Uploaded payment screenshot"
                      className="max-h-72 w-full rounded-lg object-contain"
                    />
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {extraction.payment_application && (
                    <Badge variant="neutral">{extraction.payment_application}</Badge>
                  )}
                  {extraction.bank_name && (
                    <Badge variant="neutral">{extraction.bank_name}</Badge>
                  )}
                  {extraction.status_shown_on_screenshot && (
                    <Badge
                      variant={
                        extraction.status_shown_on_screenshot === "completed"
                          ? "positive"
                          : extraction.status_shown_on_screenshot === "failed"
                            ? "negative"
                            : "warning"
                      }
                    >
                      Status: {extraction.status_shown_on_screenshot}
                    </Badge>
                  )}
                  {modelUsed && <Badge variant="neutral">{modelUsed}</Badge>}
                </div>

                {(extraction.status_shown_on_screenshot === "pending" ||
                  extraction.status_shown_on_screenshot === "failed" ||
                  extraction.document_type === "unsupported" ||
                  extraction.document_type === "ambiguous") && (
                  <div className="rounded-xl bg-[var(--pending-bg)] px-3 py-2 text-[11px] text-[var(--pending-text)]">
                    <strong>Attention:</strong> Screenshot indicates{" "}
                    {extraction.status_shown_on_screenshot ??
                      extraction.document_type}
                    . Verify carefully before saving.
                  </div>
                )}

                {(extraction.missing_fields.length > 0 ||
                  lowConfidenceFields.length > 0) && (
                  <div className="rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-[11px] text-[var(--muted-foreground)] space-y-1">
                    {extraction.missing_fields.length > 0 && (
                      <p>
                        <strong>Missing:</strong>{" "}
                        {extraction.missing_fields.join(", ")}
                      </p>
                    )}
                    {lowConfidenceFields.length > 0 && (
                      <p>
                        <strong>Low confidence:</strong>{" "}
                        {lowConfidenceFields.join(", ")}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Right: Editable Transaction Review Form */}
              <div className="space-y-3 md:col-span-7">
                {duplicateWarning &&
                  (duplicateWarning.duplicateTransaction ||
                    duplicateWarning.duplicateDocument ||
                    duplicateWarning.duplicateJob) && (
                    <div className="space-y-1 rounded-xl bg-[var(--money-out-bg)] px-3 py-2.5 text-xs text-[var(--money-out-text)]">
                      <p className="flex items-center gap-1.5 font-semibold">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        {duplicateWarning.message ?? "Possible Duplicate Detected"}
                      </p>
                      {duplicateWarning.duplicateTransaction && (
                        <p className="text-[11px]">
                          Matching UTR/Ref{" "}
                          <strong>
                            {duplicateWarning.duplicateTransaction.referenceNumber}
                          </strong>{" "}
                          already exists:{" "}
                          <Link
                            href={`/money/${duplicateWarning.duplicateTransaction.id}`}
                            className="underline font-semibold"
                          >
                            {duplicateWarning.duplicateTransaction.purpose} (
                            {formatCurrency(
                              duplicateWarning.duplicateTransaction.amount,
                            )}
                            )
                          </Link>
                        </p>
                      )}
                      {duplicateWarning.duplicateJob &&
                        (duplicateWarning.duplicateJob.transactionId ||
                          duplicateWarning.duplicateJob.duplicateTransactionId) && (
                          <p className="text-[11px]">
                            <Link
                              href={`/money/${
                                duplicateWarning.duplicateJob.transactionId ??
                                duplicateWarning.duplicateJob.duplicateTransactionId
                              }`}
                              className="underline font-semibold"
                            >
                              View Existing Transaction
                            </Link>
                          </p>
                        )}
                      {duplicateWarning.duplicateDocument && (
                        <p className="text-[11px]">
                          Identical screenshot already uploaded:{" "}
                          <strong>
                            {duplicateWarning.duplicateDocument.title}
                          </strong>
                        </p>
                      )}
                    </div>
                  )}

                {/* Direction */}
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[var(--foreground)]">
                    Direction *{" "}
                    {directionNeedsChoice && (
                      <span className="font-normal text-[var(--pending-text)]">
                        (Unclear from screenshot — please confirm)
                      </span>
                    )}
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDirection("in");
                        setDirectionNeedsChoice(false);
                      }}
                      className={cn(
                        "flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold cursor-pointer",
                        direction === "in"
                          ? "bg-[var(--money-in-bg)] text-[var(--money-in-text)] ring-1 ring-[var(--money-in-border)]"
                          : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)]",
                      )}
                    >
                      <ArrowDownLeft className="h-3.5 w-3.5" />
                      Money In
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDirection("out");
                        setDirectionNeedsChoice(false);
                      }}
                      className={cn(
                        "flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold cursor-pointer",
                        direction === "out"
                          ? "bg-[var(--money-out-bg)] text-[var(--money-out-text)] ring-1 ring-[var(--money-out-border)]"
                          : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)]",
                      )}
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" />
                      Money Out
                    </button>
                  </div>
                </div>

                <WorkspaceDestinationField
                  value={targetWorkspaceId}
                  onChange={setTargetWorkspaceId}
                  label="General / Company Destination *"
                />

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      {direction === "in" ? "Payer Name" : "Receiver Name"}
                    </label>
                    <Input
                      value={counterpartyName}
                      onChange={(e) => {
                        setCounterpartyName(e.target.value);
                        setMatchedPersonId("");
                      }}
                      placeholder="Counterparty name"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Link Existing Person (Optional)
                    </label>
                    <select
                      value={matchedPersonId}
                      onChange={(e) => {
                        setMatchedPersonId(e.target.value);
                        const p = wsPeople.find((x) => x.id === e.target.value);
                        if (p) setCounterpartyName(p.fullName);
                      }}
                      className={SELECT_CONTROL_CLASS}
                    >
                      <option value="">Auto / Create if named</option>
                      {wsPeople.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.fullName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Amount (INR) *
                    </label>
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      placeholder="0.00"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Counterparty UPI ID
                    </label>
                    <Input
                      value={counterpartyUpiId}
                      onChange={(e) => setCounterpartyUpiId(e.target.value)}
                      placeholder="name@bank"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium">
                      UTR / Transaction ID
                    </label>
                    <Input
                      value={referenceNumber}
                      onChange={(e) => setReferenceNumber(e.target.value)}
                      placeholder="Exact 12-digit UTR or UPI Ref"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Date *
                    </label>
                    <Input
                      type="date"
                      required
                      value={transactionDate}
                      onChange={(e) => setTransactionDate(e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Time (Optional)
                    </label>
                    <Input
                      value={transactionTime}
                      onChange={(e) => setTransactionTime(e.target.value)}
                      placeholder="e.g. 14:35"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium">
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

                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Category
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

                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium">
                      Description / Purpose *
                    </label>
                    <Input
                      required
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="What was this payment for?"
                    />
                  </div>
                </div>
              </div>
            </div>

            {saveError && (
              <p className="rounded-xl bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {saveError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setStep("upload")}
              >
                Back
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Saving Transaction &amp; Proof...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Confirm &amp; Save Transaction
                  </>
                )}
              </Button>
            </div>
          </form>
        )}

        {/* STEP 3: SAVED + BRANDED RECEIPT / VOUCHER PDF */}
        {step === "saved" && savedTx && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[var(--money-in-bg)] px-4 py-3 text-xs text-[var(--money-in-text)] space-y-1">
              <p className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="h-4 w-4" />
                {savedTx.direction === "in" ? "Money In" : "Money Out"} saved:{" "}
                {savedTx.purpose} ({formatCurrency(savedTx.amount)})
              </p>
              {proofAttachedMsg && <p className="opacity-90">{proofAttachedMsg}</p>}
            </div>

            {!generatedDoc ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--surface-subtle)] p-4">
                <div className="space-y-0.5">
                  <p className="text-xs font-semibold text-[var(--foreground)]">
                    {savedTx.direction === "in"
                      ? "Generate Branded Payment Receipt"
                      : "Generate Branded Payment Voucher"}
                  </p>
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    Includes company branding, amount in INR &amp; words, UTR,
                    and attached screenshot proof.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={generatingPdf}
                  onClick={() => void handleGenerateDocument()}
                >
                  {generatingPdf ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Generating...
                    </>
                  ) : (
                    <>
                      <FileText className="h-3.5 w-3.5" />
                      Generate{" "}
                      {savedTx.direction === "in" ? "Receipt" : "Voucher"} PDF
                    </>
                  )}
                </Button>
              </div>
            ) : (
              <div className="space-y-3 rounded-xl bg-[var(--surface-subtle)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-[var(--foreground)]">
                      {generatedDoc.label} Ready ({generatedDoc.docNumber})
                    </p>
                    <p className="text-[11px] text-[var(--muted-foreground)]">
                      {generatedDoc.file.name}
                      {generatedDoc.savedToVault ? " · Saved to Vault" : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setPdfPreviewOpen((p) => !p)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {pdfPreviewOpen ? "Hide Preview" : "Preview"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        void shareFileWithSystemSheet({
                          file: generatedDoc.file,
                          title: `${generatedDoc.label} ${generatedDoc.docNumber}`,
                          text: `${generatedDoc.label} for ${savedTx.purpose}`,
                        }).then((r) => {
                          if (!r.ok && r.method === "unsupported") {
                            triggerBrowserFileDownload(
                              generatedDoc.file,
                              generatedDoc.file.name,
                            );
                          }
                        });
                      }}
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      Share
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        triggerBrowserFileDownload(
                          generatedDoc.file,
                          generatedDoc.file.name,
                        )
                      }
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </Button>
                    {r2Configured && !generatedDoc.savedToVault && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={savingToVault}
                        onClick={() => void handleSaveGeneratedToVault()}
                      >
                        {savingToVault ? "Saving..." : "Save to Vault"}
                      </Button>
                    )}
                  </div>
                </div>

                {pdfPreviewOpen && (
                  <iframe
                    src={generatedDoc.objectUrl}
                    title={generatedDoc.file.name}
                    className="h-[46vh] w-full rounded-lg bg-white"
                  />
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <Link
                href={`/money/${savedTx.id}`}
                className="text-xs font-semibold text-[var(--primary)] hover:underline"
              >
                Open Transaction Detail →
              </Link>
              <Button type="button" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
