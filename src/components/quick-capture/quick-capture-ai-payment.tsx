"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Camera,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  History,
  Loader2,
  PenLine,
  RotateCcw,
  Share2,
  Sparkles,
  UploadCloud,
} from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { ScanJobsHistory } from "@/components/money/scan-jobs-history";
import { Button } from "@/components/ui/button";
import {
  isNativeAndroidRuntime,
  openAndroidAppSettings,
  requestFeaturePermissionWithRationale,
} from "@/lib/mobile/permissions";
import { Input } from "@/components/ui/input";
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
import type { PaymentScanJobRecord } from "@/lib/money/scan-jobs-types";
import {
  shareFileWithSystemSheet,
  triggerBrowserFileDownload,
} from "@/lib/documents/share-utils";
import { toPaise } from "@/lib/finance/financial-rules";
import { combineIstDateAndTime } from "@/lib/date/payment-datetime";
import { buildBrandedTransactionPdf } from "@/lib/finance/voucher-client-builder";
import { normalizeProofBlobToPdfImage } from "@/lib/finance/voucher-image-client";
import { formatCurrency } from "@/lib/format";
import {
  ALLOWED_SCAN_IMAGE_MIME_TYPES,
  buildAiReviewDefaults,
  evaluateAutoRecordEligibility,
  MAX_SCAN_IMAGE_BYTES,
  normalizeExtractedDateForInput,
  resolveCounterpartyFromExtraction,
  type PaymentScreenshotExtraction,
} from "@/lib/money/scan-payment-schema";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { cn } from "@/lib/utils";
import { PAYMENT_METHODS } from "@/lib/validation/business-constants";
import type {
  PaymentMethod,
  TransactionRecord,
  Workspace,
} from "@/types/workspace";

type AiPhase =
  | "idle"
  | "scanning"
  | "queued_background"
  | "duplicate"
  | "auto_saved"
  | "needs_review"
  | "error";

export function QuickCaptureAiPayment({
  workspaceId,
  workspaces,
  r2Configured,
  peopleOptions,
  onSwitchToManual,
  onTransactionCreated,
  onClose,
}: {
  workspaceId: string;
  workspaces: Workspace[];
  r2Configured: boolean;
  peopleOptions: { id: string; fullName: string; mobile: string | null }[];
  onSwitchToManual: () => void;
  onTransactionCreated: (workspaceId: string) => void;
  onClose: () => void;
}) {
  const { user } = useWorkspace();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const cameraInputRef = React.useRef<HTMLInputElement>(null);

  const [phase, setPhase] = React.useState<AiPhase>("idle");
  const [isDragging, setIsDragging] = React.useState(false);
  const [screenshotFile, setScreenshotFile] = React.useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);

  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [extraction, setExtraction] =
    React.useState<PaymentScreenshotExtraction | null>(null);
  const [reviewReasons, setReviewReasons] = React.useState<string[]>([]);

  const [duplicateInfo, setDuplicateInfo] = React.useState<{
    duplicateKind?: ScanDuplicateKind;
    message?: string | null;
    txId?: string;
    purpose?: string;
    amount?: number;
    referenceNumber?: string;
    docTitle?: string;
    jobFileName?: string;
  } | null>(null);

  const [savedTx, setSavedTx] = React.useState<TransactionRecord | null>(null);
  const [savedPartyLabel, setSavedPartyLabel] = React.useState("");
  const [savedUpiId, setSavedUpiId] = React.useState("");
  const [savedAppLabel, setSavedAppLabel] = React.useState("");
  const [proofWarning, setProofWarning] = React.useState<string | null>(null);
  const [scanStageLabel, setScanStageLabel] = React.useState(
    "Reading payment details...",
  );
  const [isDeploymentMismatch, setIsDeploymentMismatch] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState<number>(0);
  const [queuedJob, setQueuedJob] = React.useState<PaymentScanJobRecord | null>(
    null,
  );
  const [uploadDurationMs, setUploadDurationMs] = React.useState<number | null>(
    null,
  );
  const [jobsRefreshTrigger, setJobsRefreshTrigger] = React.useState(0);
  const [showScanHistory, setShowScanHistory] = React.useState(false);
  const [generatingPdf, setGeneratingPdf] = React.useState(false);
  const savingLockRef = React.useRef(false);

  // Compact correction state (only shown when uncertain / pending / failed)
  const [revDirection, setRevDirection] = React.useState<"in" | "out">("out");
  const [revAmount, setRevAmount] = React.useState("");
  const [revCounterparty, setRevCounterparty] = React.useState("");
  const [revUpiId, setRevUpiId] = React.useState("");
  const [revRef, setRevRef] = React.useState("");
  const [revDate, setRevDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [revMethod, setRevMethod] = React.useState<PaymentMethod>("upi");
  const [revDescription, setRevDescription] = React.useState("");
  const [revStatus, setRevStatus] = React.useState<"recorded" | "pending">(
    "recorded",
  );
  const [savingReview, setSavingReview] = React.useState(false);

  React.useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  function resetAiFlow() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setScreenshotFile(null);
    setExtraction(null);
    setReviewReasons([]);
    setDuplicateInfo(null);
    setSavedTx(null);
    setProofWarning(null);
    setQueuedJob(null);
    setUploadProgress(0);
    setUploadDurationMs(null);
    setIsDeploymentMismatch(false);
    setErrorText(null);
    setPhase("idle");
  }

  async function saveTransactionAndAttachProof(params: {
    file: File;
    ext: PaymentScreenshotExtraction;
    direction: "in" | "out";
    amountInr: number;
    partyName: string;
    partyUpi: string;
    ownAccountNote: string;
    referenceNumber: string;
    txDate: string;
    status: "recorded" | "pending";
  }): Promise<{
    ok: boolean;
    error?: string;
    isDeploymentMismatch?: boolean;
    proofWarning?: string;
    tx?: TransactionRecord;
  }> {
    if (savingLockRef.current) {
      return { ok: false, error: "Save already in progress." };
    }
    savingLockRef.current = true;
    try {
    const matched = params.partyName
      ? peopleOptions.find(
          (p) =>
            p.fullName.trim().toLowerCase() ===
            params.partyName.trim().toLowerCase(),
        )
      : undefined;

    const purpose =
      params.ext.description ||
      (params.partyName
        ? `${params.direction === "in" ? "Received from" : "Paid to"} ${params.partyName}`
        : params.direction === "in"
          ? "Payment Received"
          : "Payment Paid");

    const noteParts = [
      params.ownAccountNote,
      params.ext.payment_application
        ? `App: ${params.ext.payment_application}`
        : "",
      params.ext.bank_name ? `Bank: ${params.ext.bank_name}` : "",
      params.partyUpi ? `Party UPI: ${params.partyUpi}` : "",
      params.ext.transaction_id &&
      params.ext.bank_reference_number &&
      params.ext.transaction_id !== params.ext.bank_reference_number
        ? `Txn ID: ${params.ext.transaction_id}`
        : "",
      params.ext.transaction_time
        ? `Time: ${params.ext.transaction_time}`
        : "",
    ].filter(Boolean);

    const structuredTransactionDate = combineIstDateAndTime(
      params.txDate,
      params.ext.transaction_time,
    );

    const method: PaymentMethod = params.ext.payment_method ?? "upi";
    let res: Awaited<ReturnType<typeof recordTransactionAction>>;
    try {
      res = await recordTransactionAction({
        workspaceId,
        direction: params.direction,
        personId: matched?.id ?? null,
        newPersonName: !matched && params.partyName ? params.partyName : null,
        amount: params.amountInr,
        transactionDate: structuredTransactionDate,
        purpose,
        category:
          params.direction === "in" ? "Customer Payment" : "Vendor Payment",
        paymentMethod: method,
        referenceNumber: params.referenceNumber || null,
        status:
          params.status === "pending"
            ? "pending"
            : r2Configured
              ? "proof_attached"
              : "recorded",
        notes: noteParts.join(" · ") || null,
      });
    } catch (err) {
      const safe = getSafeClientActionError(
        err,
        "Saving the transaction failed due to a connection error.",
      );
      return {
        ok: false,
        error: safe.message,
        isDeploymentMismatch: safe.isDeploymentMismatch,
      };
    }

    if (res.status !== "success" || !res.data?.id) {
      return { ok: false, error: res.message ?? "Unable to save transaction." };
    }

    let proofWarn: string | undefined;
    if (r2Configured) {
      setScanStageLabel("Attaching original payment proof...");
      try {
        const up = await uploadDocumentToR2Client({
          workspaceId,
          category: "payment_proofs",
          title: `${params.direction === "in" ? "Receipt" : "Payment"} Proof — ${purpose}`,
          file: params.file,
          personId: res.data.personId ?? matched?.id ?? null,
          transactionId: res.data.id,
        });
        if (!up.ok) {
          proofWarn = `Transaction recorded, but payment proof upload failed (${up.error ?? "storage error"}). You can attach it from the transaction page.`;
        }
      } catch {
        proofWarn =
          "Transaction recorded, but payment proof upload failed due to a network error. You can attach it from the transaction page.";
      }
    }

    invalidateModulesForDomain("transaction");
    invalidateModulesForDomain("document");
    onTransactionCreated(workspaceId);

    const ws = workspaces.find((w) => w.id === workspaceId);
    const created: TransactionRecord = {
      id: res.data.id,
      workspaceId,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "company" ? "company" : "personal",
      personId: res.data.personId ?? matched?.id ?? null,
      personName: params.partyName || null,
      projectId: null,
      projectName: null,
      obligationId: null,
      direction: params.direction,
      amount: params.amountInr,
      currency: "INR",
      transactionDate: structuredTransactionDate,
      purpose,
      category:
        params.direction === "in" ? "Customer Payment" : "Vendor Payment",
      paymentMethod: method,
      referenceNumber: params.referenceNumber || null,
      status: params.status === "pending" ? "pending" : "recorded",
      notes: noteParts.join(" · ") || null,
      createdAt: new Date().toISOString(),
    };

    return { ok: true, tx: created, proofWarning: proofWarn };
    } finally {
      savingLockRef.current = false;
    }
  }

  async function processScreenshot(file: File | null) {
    if (!file) return;
    if (!workspaceId) {
      setErrorText("Select a General or Company workspace first.");
      setPhase("error");
      return;
    }

    const mime =
      file.type.toLowerCase() === "image/jpg"
        ? "image/jpeg"
        : file.type.toLowerCase();
    if (!ALLOWED_SCAN_IMAGE_MIME_TYPES.has(mime)) {
      setErrorText("Unsupported format. Upload a PNG, JPG, JPEG, or WebP screenshot.");
      setPhase("error");
      return;
    }
    if (file.size <= 0 || file.size > MAX_SCAN_IMAGE_BYTES) {
      setErrorText("Screenshot must be between 1 byte and 10 MB.");
      setPhase("error");
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setScreenshotFile(file);
    setErrorText(null);
    setProofWarning(null);
    setQueuedJob(null);
    setUploadProgress(0);
    setUploadDurationMs(null);
    setIsDeploymentMismatch(false);
    setPhase("scanning");

    // Durable Asynchronous Path (when private storage is configured):
    // Upload original full-quality screenshot -> queue durable job -> safe to close app immediately!
    if (r2Configured) {
      setScanStageLabel("Uploading screenshot to private storage (0%)...");
      const uploadRes = await new Promise<{
        ok: boolean;
        status: number;
        job?: PaymentScanJobRecord;
        uploadMs?: number;
        error?: string;
        duplicate?: boolean;
        duplicateKind?: ScanDuplicateKind;
        duplicateJob?: DuplicateScanJobSummary | null;
        duplicateDocument?: { id: string; title: string; fileName: string } | null;
        duplicateTransaction?: {
          id: string;
          purpose: string;
          amount: number;
          referenceNumber: string;
        } | null;
      }>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/money/scan-jobs");
        xhr.timeout = 45_000;
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
            setUploadProgress(pct);
            setScanStageLabel(`Uploading screenshot to private storage (${pct}%)...`);
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText || "{}") as {
              ok?: boolean;
              job?: PaymentScanJobRecord;
              uploadMs?: number;
              error?: string;
              duplicate?: boolean;
              duplicateKind?: ScanDuplicateKind;
              duplicateJob?: DuplicateScanJobSummary | null;
              duplicateDocument?: { id: string; title: string; fileName: string } | null;
              duplicateTransaction?: {
                id: string;
                purpose: string;
                amount: number;
                referenceNumber: string;
              } | null;
            };
            if (xhr.status >= 200 && xhr.status < 300 && parsed.ok && parsed.job) {
              setUploadProgress(100);
              resolve({
                ok: true,
                status: xhr.status,
                job: parsed.job,
                uploadMs: parsed.uploadMs,
              });
            } else {
              resolve({
                ok: false,
                status: xhr.status,
                error:
                  parsed.error ??
                  "Upload failed before queuing background scan.",
                duplicate: Boolean(parsed.duplicate),
                duplicateKind: parsed.duplicateKind,
                duplicateJob: parsed.duplicateJob ?? null,
                duplicateDocument: parsed.duplicateDocument ?? null,
                duplicateTransaction: parsed.duplicateTransaction ?? null,
              });
            }
          } catch {
            resolve({
              ok: false,
              status: xhr.status,
              error: "Invalid server response while queuing background scan.",
            });
          }
        };
        xhr.onerror = () => {
          console.warn("[QuickCaptureAiPayment] XHR network error", {
            endpoint: "/api/money/scan-jobs",
            stage: "upload_queue",
          });
          resolve({
            ok: false,
            status: 0,
            error:
              "Upload was interrupted before the background job could be queued. Check your connection and retry.",
          });
        };
        xhr.ontimeout = () => {
          console.warn("[QuickCaptureAiPayment] XHR timeout", {
            endpoint: "/api/money/scan-jobs",
            stage: "upload_queue",
          });
          resolve({
            ok: false,
            status: 0,
            error:
              "Upload timed out before the background job could be queued. Check your connection and retry.",
          });
        };
        xhr.onabort = () =>
          resolve({
            ok: false,
            status: 0,
            error: "Upload was cancelled before queuing.",
          });

        const fd = new FormData();
        fd.set("file", file);
        fd.set("workspaceId", workspaceId);
        xhr.send(fd);
      });

      if (uploadRes.ok && uploadRes.job) {
        setQueuedJob(uploadRes.job);
        setUploadDurationMs(uploadRes.uploadMs ?? null);
        setJobsRefreshTrigger((n) => n + 1);
        setPhase("queued_background");
        return;
      }

      if (uploadRes.status === 409 && uploadRes.duplicate) {
        const linkedTxId =
          uploadRes.duplicateTransaction?.id ??
          uploadRes.duplicateJob?.transactionId ??
          uploadRes.duplicateJob?.duplicateTransactionId ??
          undefined;
        setDuplicateInfo({
          duplicateKind: uploadRes.duplicateKind,
          message: uploadRes.error ?? null,
          txId: linkedTxId,
          purpose: uploadRes.duplicateTransaction?.purpose,
          amount: uploadRes.duplicateTransaction?.amount,
          referenceNumber: uploadRes.duplicateTransaction?.referenceNumber,
          docTitle: uploadRes.duplicateDocument?.title,
          jobFileName: uploadRes.duplicateJob?.fileName,
        });
        setJobsRefreshTrigger((n) => n + 1);
        setPhase("duplicate");
        return;
      }

      // If migration hasn't been applied yet (500 migration message), fall back only if not a network interrupt
      if (uploadRes.status === 0 || uploadRes.status < 500) {
        setErrorText(uploadRes.error ?? "Unable to upload payment screenshot.");
        setPhase("error");
        return;
      }
      if (!/migration/i.test(uploadRes.error ?? "")) {
        setErrorText(uploadRes.error ?? "Unable to queue background scan.");
        setPhase("error");
        return;
      }
    }

    setScanStageLabel("Optimizing image for AI scanner...");

    // Stage 2: Resize/compress copy ONLY for AI scan (original `file` stays untouched for proof)
    const scanFile = await prepareScreenshotForAiScan(file);

    // Stage 3-4: Upload to /api/money/scan-payment & parse Gemini extraction
    setScanStageLabel("Reading payment details...");
    let scanRes: Response;
    try {
      const fd = new FormData();
      fd.set("file", scanFile);
      fd.set("workspaceId", workspaceId);

      scanRes = await fetch("/api/money/scan-payment", {
        method: "POST",
        body: fd,
      });
    } catch {
      setErrorText(
        "Scanner upload failed due to a network interruption. Check your connection and tap Retry Scan.",
      );
      setPhase("error");
      return;
    }

    const json = (await scanRes.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      contentHash?: string;
      extraction?: PaymentScreenshotExtraction;
    };

    if (!scanRes.ok || !json.ok || !json.extraction) {
      setErrorText(
        json.error ??
          "Could not read payment details from this screenshot. Try again or enter manually.",
      );
      setPhase("error");
      return;
    }

    const ext = json.extraction;
    const hash = json.contentHash ?? null;
    setExtraction(ext);

    const bestRef = (
      ext.bank_reference_number ||
      ext.transaction_id ||
      ""
    ).trim();

    // Stage 5: Duplicate check (isolated from screenshot reading errors)
    setScanStageLabel("Checking for duplicate UTR...");
    let duplicateCheckWarning: string | null = null;
    try {
      const dupRes = await checkPaymentDuplicateAction({
        workspaceId,
        referenceNumber: bestRef || null,
        contentHash: hash,
      });

      if (
        dupRes.status === "success" &&
        dupRes.data &&
        (dupRes.data.duplicateKind !== "none" ||
          dupRes.data.duplicateTransaction ||
          dupRes.data.duplicateDocument ||
          dupRes.data.duplicateJob)
      ) {
        const linkedTxId =
          dupRes.data.duplicateTransaction?.id ??
          dupRes.data.duplicateJob?.transactionId ??
          dupRes.data.duplicateJob?.duplicateTransactionId ??
          undefined;
        setDuplicateInfo({
          duplicateKind: dupRes.data.duplicateKind,
          message: dupRes.data.message,
          txId: linkedTxId,
          purpose: dupRes.data.duplicateTransaction?.purpose,
          amount: dupRes.data.duplicateTransaction?.amount,
          referenceNumber:
            dupRes.data.duplicateTransaction?.referenceNumber ?? bestRef,
          docTitle: dupRes.data.duplicateDocument?.title,
          jobFileName: dupRes.data.duplicateJob?.fileName,
        });
        setPhase("duplicate");
        return;
      }
    } catch (err) {
      const safe = getSafeClientActionError(err);
      if (safe.isDeploymentMismatch) {
        setIsDeploymentMismatch(true);
        setErrorText(safe.message);
        setPhase("error");
        return;
      }
      duplicateCheckWarning =
        "Duplicate check could not complete; please confirm details before saving.";
    }

    const { counterpartyName, counterpartyUpiId, ownAccountNote } =
      resolveCounterpartyFromExtraction(ext);
    const txDate =
      normalizeExtractedDateForInput(ext.transaction_date) ||
      new Date().toISOString().slice(0, 10);

    const eligibility = evaluateAutoRecordEligibility(ext);

    // Stage 6-7: Auto-save transaction + attach original proof
    if (eligibility.autoRecord && ext.amount_paise && !duplicateCheckWarning) {
      setScanStageLabel("Recording transaction...");
      const dir = ext.transaction_direction === "money_in" ? "in" : "out";
      const amountInr = ext.amount_paise / 100;
      const saveOut = await saveTransactionAndAttachProof({
        file,
        ext,
        direction: dir,
        amountInr,
        partyName: counterpartyName,
        partyUpi: counterpartyUpiId,
        ownAccountNote,
        referenceNumber: bestRef,
        txDate,
        status: "recorded",
      });

      if (saveOut.ok && saveOut.tx) {
        setSavedTx(saveOut.tx);
        setSavedPartyLabel(counterpartyName || counterpartyUpiId || "Counterparty");
        setSavedUpiId(counterpartyUpiId);
        setSavedAppLabel(ext.payment_application || ext.bank_name || "");
        setProofWarning(saveOut.proofWarning ?? null);
        setPhase("auto_saved");
        return;
      }

      // Preserve Gemini extraction in needs_review if saving failed!
      if (saveOut.isDeploymentMismatch) {
        setIsDeploymentMismatch(true);
      }
      const defaults = buildAiReviewDefaults(ext);
      setReviewReasons([
        `Extracted successfully, but saving failed: ${saveOut.error ?? "Please retry."}`,
      ]);
      setRevDirection(defaults.direction);
      setRevAmount(defaults.amountInrInput);
      setRevCounterparty(defaults.counterpartyName);
      setRevUpiId(defaults.counterpartyUpiId);
      setRevRef(defaults.referenceNumber);
      setRevDate(defaults.transactionDate);
      setRevMethod(defaults.paymentMethod);
      setRevDescription(defaults.description);
      setRevStatus(defaults.status);
      setErrorText(saveOut.error ?? "Transaction save failed. Review and retry.");
      setPhase("needs_review");
      return;
    }

    // Uncertain / Pending / Failed / Duplicate-check skipped -> pre-fill ALL extracted values
    const defaults = buildAiReviewDefaults(ext);
    setReviewReasons(
      duplicateCheckWarning
        ? [duplicateCheckWarning, ...eligibility.reasons]
        : eligibility.reasons,
    );
    setRevDirection(defaults.direction);
    setRevAmount(defaults.amountInrInput);
    setRevCounterparty(defaults.counterpartyName);
    setRevUpiId(defaults.counterpartyUpiId);
    setRevRef(defaults.referenceNumber);
    setRevDate(defaults.transactionDate);
    setRevMethod(defaults.paymentMethod);
    setRevDescription(defaults.description);
    setRevStatus(defaults.status);
    setPhase("needs_review");
  }

  async function handleSaveCorrection(e: React.FormEvent) {
    e.preventDefault();
    if (!screenshotFile || !extraction || savingReview) return;
    const parsedAmt = Number(revAmount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0 || toPaise(parsedAmt) <= 0) {
      setErrorText("Enter a valid positive amount.");
      return;
    }

    setSavingReview(true);
    setErrorText(null);
    try {
      const { ownAccountNote } = resolveCounterpartyFromExtraction(extraction);
      const patchedExt: PaymentScreenshotExtraction = {
        ...extraction,
        payment_method: revMethod,
        description: revDescription.trim() || extraction.description,
      };
      const out = await saveTransactionAndAttachProof({
        file: screenshotFile,
        ext: patchedExt,
        direction: revDirection,
        amountInr: parsedAmt,
        partyName: revCounterparty.trim(),
        partyUpi: revUpiId.trim(),
        ownAccountNote,
        referenceNumber: revRef.trim(),
        txDate: revDate,
        status: revStatus,
      });

      if (!out.ok || !out.tx) {
        setErrorText(out.error ?? "Unable to save transaction.");
        return;
      }

      setSavedTx(out.tx);
      setSavedPartyLabel(revCounterparty.trim() || revUpiId.trim() || "Counterparty");
      setSavedUpiId(revUpiId.trim());
      setSavedAppLabel(extraction.payment_application || extraction.bank_name || "");
      setPhase("auto_saved");
    } finally {
      setSavingReview(false);
    }
  }

  const [generatedPdf, setGeneratedPdf] = React.useState<{
    file: File;
    objectUrl: string;
    label: string;
    documentNumber: string;
  } | null>(null);
  const [showPdfPreview, setShowPdfPreview] = React.useState(false);

  React.useEffect(() => {
    return () => {
      if (generatedPdf?.objectUrl) {
        URL.revokeObjectURL(generatedPdf.objectUrl);
      }
    };
  }, [generatedPdf]);

  async function ensureGeneratedPdf() {
    if (!savedTx) return null;
    if (generatedPdf) return generatedPdf;
    const proofImages = screenshotFile
      ? [
          await normalizeProofBlobToPdfImage({
            blob: screenshotFile,
            fileName: screenshotFile.name,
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
    const nextDoc = {
      file: out.file,
      objectUrl: URL.createObjectURL(out.file),
      label: out.label,
      documentNumber: out.documentNumber,
    };
    setGeneratedPdf(nextDoc);
    return nextDoc;
  }

  async function handleDownloadReceiptOrVoucher() {
    if (!savedTx || generatingPdf) return;
    setGeneratingPdf(true);
    try {
      const doc = await ensureGeneratedPdf();
      if (doc) {
        triggerBrowserFileDownload(doc.file, doc.file.name);
      }
    } finally {
      setGeneratingPdf(false);
    }
  }

  async function handlePreviewReceiptOrVoucher() {
    if (!savedTx || generatingPdf) return;
    if (showPdfPreview && generatedPdf) {
      setShowPdfPreview(false);
      return;
    }
    setGeneratingPdf(true);
    try {
      const doc = await ensureGeneratedPdf();
      if (doc) {
        setShowPdfPreview(true);
      }
    } finally {
      setGeneratingPdf(false);
    }
  }

  async function handleShareReceiptOrVoucher() {
    if (!savedTx || generatingPdf) return;
    setGeneratingPdf(true);
    try {
      const doc = await ensureGeneratedPdf();
      if (!doc) return;
      const res = await shareFileWithSystemSheet({
        file: doc.file,
        title: doc.file.name,
        text: `${doc.label} ${doc.documentNumber}`,
      });
      if (!res.ok && res.method === "unsupported") {
        triggerBrowserFileDownload(doc.file, doc.file.name);
      }
    } finally {
      setGeneratingPdf(false);
    }
  }

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        onChange={(e) => {
          void processScreenshot(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
        className="hidden"
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        onChange={(e) => {
          void processScreenshot(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
        className="hidden"
      />

      {/* IDLE: Compact Dual-Path Payment Entry */}
      {phase === "idle" && !showScanHistory && (
        <div className="space-y-2.5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setIsDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              void processScreenshot(e.dataTransfer.files?.[0] ?? null);
            }}
            className={cn(
              "flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#e6dfd3] px-3.5 py-3 text-center transition-colors",
              isDragging
                ? "bg-[var(--primary)]/10 ring-2 ring-[var(--primary)]"
                : "bg-[var(--surface-subtle)]/80",
            )}
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--surface)] shadow-xs">
              <UploadCloud className="h-4.5 w-4.5 text-[var(--primary)]" />
            </div>

            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-[var(--foreground)]">
                Upload Payment Screenshot
              </p>
              <p className="text-[11px] text-[var(--muted-foreground)]">
                AI reads UPI, GPay, PhonePe &amp; bank receipts automatically
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Upload Payment Screenshot
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="sm:hidden"
                onClick={async () => {
                  if (isNativeAndroidRuntime()) {
                    const permStatus =
                      await requestFeaturePermissionWithRationale("camera");
                    if (permStatus !== "granted") {
                      setErrorText(
                        permStatus === "permanently_denied"
                          ? "Camera permission is blocked in Android Settings. Enable it to scan receipts."
                          : "Camera permission is required to scan receipts.",
                      );
                      if (permStatus === "permanently_denied") {
                        void openAndroidAppSettings();
                      }
                      return;
                    }
                  }
                  cameraInputRef.current?.click();
                }}
              >
                <Camera className="h-3.5 w-3.5" />
                Camera
              </Button>
            </div>

            <p className="text-[10px] text-[var(--muted-foreground)]">
              PNG, JPG, JPEG, WebP · Auto-attaches private proof
            </p>
          </div>

          <button
            type="button"
            onClick={onSwitchToManual}
            className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#e6dfd3] bg-white px-3.5 py-2.5 text-left shadow-xs transition-colors hover:border-[#cfc4b2] hover:bg-[#faf7f2] cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#f1efff] text-[#5b4ce6]">
                <PenLine className="h-4 w-4" />
              </span>
              <span>
                <span className="block text-sm font-semibold text-[#191a17]">
                  Enter Payment Manually
                </span>
                <span className="block text-[11px] text-[#7c7569]">
                  Fast cash, UPI, bank or AI text entry
                </span>
              </span>
            </span>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-[#5b4ce6]" />
          </button>

          <div className="flex justify-center pt-0.5">
            <button
              type="button"
              onClick={() => setShowScanHistory(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#e6dfd3] bg-white px-3 py-1.5 text-xs font-medium text-[#5c574d] hover:bg-[#f5f0e8] cursor-pointer"
            >
              <History className="h-3.5 w-3.5" />
              <span>View Scan History</span>
            </button>
          </div>
        </div>
      )}

      {/* SCANNING ANIMATION */}
      {phase === "scanning" && (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl bg-[var(--surface-subtle)]/80 px-6 py-10 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-[var(--primary)]" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-[var(--foreground)]">
              {scanStageLabel}
            </p>
            {uploadProgress > 0 && uploadProgress < 100 && (
              <div className="mx-auto mt-2 h-1.5 w-48 overflow-hidden rounded-full bg-[var(--border)]">
                <div
                  className="h-full bg-[var(--primary)] transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            )}
            <p className="text-xs text-[var(--muted-foreground)]">
              Uploading original screenshot securely before queuing
            </p>
          </div>
        </div>
      )}

      {/* BACKGROUND QUEUED — SAFE TO CLOSE APP */}
      {phase === "queued_background" && queuedJob && (
        <div className="space-y-4 rounded-2xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)]/55 p-4 text-xs">
          <div className="flex items-start gap-3">
            {previewUrl && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={previewUrl}
                alt={queuedJob.fileName}
                className="h-14 w-14 shrink-0 rounded-xl border border-[var(--border)] bg-white object-contain"
              />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--money-in-text)]">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--money-in-accent)]" />
                <span>Upload complete!</span>
              </div>
              <p className="text-xs font-medium text-[var(--foreground)]">
                AI is processing your payment in the background. You can safely
                close this app.
              </p>
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Job #{queuedJob.id.slice(0, 8).toUpperCase()} ·{" "}
                {queuedJob.fileName}
                {uploadDurationMs ? ` · Uploaded in ${uploadDurationMs}ms` : ""}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" onClick={onClose}>
              Done
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={resetAiFlow}
            >
              Upload Another
            </Button>
          </div>
        </div>
      )}

      {/* DUPLICATE DETECTED */}
      {phase === "duplicate" && duplicateInfo && (
        <div className="space-y-4 rounded-2xl bg-[var(--pending-bg)]/80 p-4 text-xs text-[var(--pending-text)]">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">
                {duplicateInfo.message ??
                  (duplicateInfo.duplicateKind === "recorded_transaction" ||
                  (duplicateInfo.txId && duplicateInfo.purpose)
                    ? "A transaction with this payment reference has already been recorded."
                    : duplicateInfo.duplicateKind === "queued_job"
                      ? "This screenshot is already waiting to be processed."
                      : duplicateInfo.duplicateKind === "processing_job"
                        ? "This screenshot is currently being processed."
                        : duplicateInfo.duplicateKind === "completed_scan"
                          ? "This screenshot has already been scanned."
                          : "This screenshot has already been uploaded.")}
              </p>
              {duplicateInfo.txId && duplicateInfo.purpose && (
                <p>
                  Existing record:{" "}
                  <strong>
                    {duplicateInfo.purpose}{" "}
                    {duplicateInfo.amount
                      ? `(${formatCurrency(duplicateInfo.amount)})`
                      : ""}
                  </strong>
                  {duplicateInfo.referenceNumber
                    ? ` · Ref ${duplicateInfo.referenceNumber}`
                    : ""}
                </p>
              )}
              {!duplicateInfo.purpose && duplicateInfo.docTitle && (
                <p>
                  Existing document: <strong>{duplicateInfo.docTitle}</strong>
                </p>
              )}
              {!duplicateInfo.purpose &&
                !duplicateInfo.docTitle &&
                duplicateInfo.jobFileName && (
                  <p>
                    File: <strong>{duplicateInfo.jobFileName}</strong>
                  </p>
                )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {duplicateInfo.txId && (
              <Link
                href={`/money/${duplicateInfo.txId}`}
                onClick={onClose}
                className="inline-flex h-8 items-center rounded-xl bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--foreground)] shadow-2xs hover:bg-[var(--surface-subtle)]"
              >
                View Existing Transaction
              </Link>
            )}
            <Button type="button" size="sm" variant="outline" onClick={resetAiFlow}>
              <RotateCcw className="h-3.5 w-3.5" />
              Scan Another
            </Button>
          </div>
        </div>
      )}

      {/* AUTO-SAVED SUCCESS STATE */}
      {phase === "auto_saved" && savedTx && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="rounded-xl bg-[var(--surface-subtle)]/85 p-3">
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Direction
              </p>
              <p className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-[var(--foreground)]">
                {savedTx.direction === "in" ? (
                  <ArrowDownLeft className="h-4 w-4 text-[var(--money-in-accent)]" />
                ) : (
                  <ArrowUpRight className="h-4 w-4 text-[var(--money-out-accent)]" />
                )}
                {savedTx.direction === "in" ? "Money In" : "Money Out"}
              </p>
              <p
                className={cn(
                  "text-xs font-semibold tabular-nums",
                  savedTx.direction === "in"
                    ? "text-[var(--money-in-text)]"
                    : "text-[var(--money-out-text)]",
                )}
              >
                {formatCurrency(savedTx.amount)}
              </p>
            </div>

            <div className="rounded-xl bg-[var(--surface-subtle)]/85 p-3">
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Payment method
              </p>
              <p className="mt-0.5 text-sm font-semibold text-[var(--foreground)] uppercase">
                {savedTx.paymentMethod.replace("_", " ")}
              </p>
              <p className="text-xs text-[var(--muted-foreground)]">
                {savedAppLabel || "Captured from screenshot"}
              </p>
            </div>

            <div className="rounded-xl bg-[var(--surface-subtle)]/85 p-3">
              <p className="text-[11px] text-[var(--muted-foreground)]">
                {savedTx.direction === "in" ? "Paid by" : "Paid to"}
              </p>
              <p className="mt-0.5 truncate text-sm font-semibold text-[var(--foreground)]">
                {savedPartyLabel}
              </p>
              <p className="truncate text-xs text-[var(--muted-foreground)]">
                {savedUpiId || savedTx.workspaceName}
              </p>
            </div>

            <div className="rounded-xl bg-[var(--surface-subtle)]/85 p-3">
              <p className="text-[11px] text-[var(--muted-foreground)]">
                UTR / Reference
              </p>
              <p className="mt-0.5 truncate text-sm font-semibold text-[var(--foreground)]">
                {savedTx.referenceNumber || "—"}
              </p>
              <p className="text-xs text-[var(--muted-foreground)]">
                Automatically extracted
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 rounded-xl bg-[var(--money-in-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--money-in-text)]">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--money-in-accent)]" />
            <span>
              {savedTx.direction === "in"
                ? `${formatCurrency(savedTx.amount)} received from ${savedPartyLabel}. Transaction recorded.`
                : `${formatCurrency(savedTx.amount)} paid to ${savedPartyLabel}. Transaction recorded.`}
            </span>
          </div>

          {proofWarning && (
            <p className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3.5 py-2 text-xs text-[var(--pending-text)]">
              {proofWarning}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/money/${savedTx.id}`}
                onClick={onClose}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[var(--primary)] px-3 text-xs font-semibold text-[var(--primary-foreground)]"
              >
                <FileText className="h-3.5 w-3.5" />
                Open in Money
              </Link>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={generatingPdf}
                onClick={() => void handlePreviewReceiptOrVoucher()}
              >
                <Eye className="h-3.5 w-3.5" />
                {showPdfPreview ? "Hide Preview" : "Preview PDF"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={generatingPdf}
                onClick={() => void handleDownloadReceiptOrVoucher()}
              >
                {generatingPdf ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {savedTx.direction === "in"
                  ? "Download Receipt"
                  : "Download Voucher"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={generatingPdf}
                onClick={() => void handleShareReceiptOrVoucher()}
              >
                <Share2 className="h-3.5 w-3.5" />
                Share
              </Button>
            </div>

            <Button type="button" size="sm" variant="ghost" onClick={resetAiFlow}>
              <RotateCcw className="h-3.5 w-3.5" />
              Scan Another
            </Button>
          </div>

          {showPdfPreview && generatedPdf && (
            <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-white">
              <iframe
                src={generatedPdf.objectUrl}
                title={`${generatedPdf.label} ${generatedPdf.documentNumber}`}
                className="h-[420px] w-full"
              />
            </div>
          )}
        </div>
      )}

      {/* NEEDS COMPACT REVIEW (uncertain / pending / failed / missing fields) */}
      {phase === "needs_review" && extraction && (
        <form onSubmit={handleSaveCorrection} className="space-y-3">
          <div className="rounded-xl bg-[var(--pending-bg)]/80 px-3.5 py-2.5 text-xs text-[var(--pending-text)] space-y-1">
            <p className="font-semibold">
              Quick confirmation needed before recording:
            </p>
            <ul className="list-disc pl-4 text-[11px]">
              {reviewReasons.map((r, idx) => (
                <li key={idx}>{r}</li>
              ))}
            </ul>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setRevDirection("in")}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold cursor-pointer",
                revDirection === "in"
                  ? "bg-[var(--money-in-bg)] text-[var(--money-in-text)] ring-1 ring-[var(--money-in-border)]"
                  : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)]",
              )}
            >
              <ArrowDownLeft className="h-3.5 w-3.5" />
              Money In
            </button>
            <button
              type="button"
              onClick={() => setRevDirection("out")}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold cursor-pointer",
                revDirection === "out"
                  ? "bg-[var(--money-out-bg)] text-[var(--money-out-text)] ring-1 ring-[var(--money-out-border)]"
                  : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)]",
              )}
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
              Money Out
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium">
                Amount (₹) *
              </label>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={revAmount}
                onChange={(e) => setRevAmount(e.target.value)}
                placeholder="0.00"
                className={!revAmount ? "ring-1 ring-[var(--pending-border)]" : ""}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                {revDirection === "in" ? "Paid by" : "Paid to"}
              </label>
              <Input
                value={revCounterparty}
                onChange={(e) => setRevCounterparty(e.target.value)}
                placeholder="Counterparty name"
                className={!revCounterparty ? "ring-1 ring-[var(--pending-border)]" : ""}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Counterparty UPI ID
              </label>
              <Input
                value={revUpiId}
                onChange={(e) => setRevUpiId(e.target.value)}
                placeholder="name@bank"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                UTR / Reference
              </label>
              <Input
                value={revRef}
                onChange={(e) => setRevRef(e.target.value)}
                placeholder="Transaction ID / UTR"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Date *</label>
              <Input
                type="date"
                required
                value={revDate}
                onChange={(e) => setRevDate(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Payment Method
              </label>
              <select
                value={revMethod}
                onChange={(e) => setRevMethod(e.target.value as PaymentMethod)}
                className="h-9 w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs uppercase"
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m.replace("_", " ").toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Description
              </label>
              <Input
                value={revDescription}
                onChange={(e) => setRevDescription(e.target.value)}
                placeholder="Payment description"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Status</label>
              <select
                value={revStatus}
                onChange={(e) =>
                  setRevStatus(e.target.value as "recorded" | "pending")
                }
                className="h-9 w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs"
              >
                <option value="pending">Pending (Not settled yet)</option>
                <option value="recorded">Completed / Recorded</option>
              </select>
            </div>
          </div>

          {errorText && (
            <p className="rounded-xl bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
              {errorText}
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={resetAiFlow}>
              Scan Another
            </Button>
            <Button type="submit" size="sm" disabled={savingReview}>
              {savingReview ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Saving...
                </>
              ) : (
                "Confirm & Save"
              )}
            </Button>
          </div>
        </form>
      )}

      {/* ERROR STATE */}
      {phase === "error" && (
        <div className="space-y-3 rounded-2xl bg-[var(--money-out-bg)] p-4 text-xs text-[var(--money-out-text)]">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorText}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isDeploymentMismatch ? (
              <Button
                type="button"
                size="sm"
                onClick={() => window.location.reload()}
              >
                Refresh Page
              </Button>
            ) : (
              screenshotFile && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void processScreenshot(screenshotFile)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retry Scan
                </Button>
              )
            )}
            <Button type="button" size="sm" variant="outline" onClick={resetAiFlow}>
              Try Another Screenshot
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onSwitchToManual}
            >
              Enter manually instead
            </Button>
          </div>
        </div>
      )}

      {/* Background Scan History (moved out of primary idle flow) */}
      {(showScanHistory || phase !== "idle") && (
        <div className="space-y-2.5">
          {showScanHistory && phase === "idle" && (
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#191a17]">
                Background AI Payment Scans
              </span>
              <button
                type="button"
                onClick={() => setShowScanHistory(false)}
                className="text-xs font-semibold text-[#5b4ce6] hover:underline cursor-pointer"
              >
                ← Back to Upload
              </button>
            </div>
          )}
          <ScanJobsHistory
            workspaceId={workspaceId}
            refreshTrigger={jobsRefreshTrigger}
            compact
            onJobSaved={onTransactionCreated}
            onNavigate={onClose}
          />
        </div>
      )}
    </div>
  );
}

