"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Building2,
  Check,
  FileDown,
  ImagePlus,
  Loader2,
  Lock,
  Trash2,
  User,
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
import { useWorkspace } from "@/context/workspace-context";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import {
  amountToIndianWords,
  formatVoucherNumber,
  resolveVoucherIdentity,
  type VoucherIdentityMode,
} from "@/lib/finance/voucher";
import {
  downloadPdfBytes,
  normalizeProofBlobToPdfImage,
} from "@/lib/finance/voucher-image-client";
import {
  generatePaymentVoucherPdfBytes,
  type VoucherProofImageInput,
} from "@/lib/finance/voucher-pdf";
import { formatCurrency } from "@/lib/format";
import {
  isProofImageMimeOrFileName,
  validateVoucherProofImageFile,
} from "@/lib/r2/proof-validation";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type {
  DocumentMetadataRecord,
  TransactionRecord,
  WorkspaceVoucherBranding,
} from "@/types/workspace";

interface SavedProofItem {
  id: string;
  title: string;
  fileName: string;
  mimeType?: string;
}

interface SessionProofItem {
  localId: string;
  file: File;
  previewUrl: string;
}

export function PaymentVoucherDialog({
  open,
  onClose,
  transaction,
  savedDocuments = [],
  initialBrandingByWorkspace,
}: {
  open: boolean;
  onClose: () => void;
  transaction: TransactionRecord | null;
  savedDocuments?: (
    | DocumentMetadataRecord
    | { id: string; title: string; fileName: string; fileSizeBytes: number; mimeType?: string }
  )[];
  initialBrandingByWorkspace?: Record<string, WorkspaceVoucherBranding>;
}) {
  if (!open || !transaction || transaction.direction !== "out") {
    return null;
  }

  return (
    <PaymentVoucherDialogInner
      key={transaction.id}
      open={open}
      onClose={onClose}
      transaction={transaction}
      savedDocuments={savedDocuments}
      initialBrandingByWorkspace={initialBrandingByWorkspace}
    />
  );
}

function PaymentVoucherDialogInner({
  open,
  onClose,
  transaction,
  savedDocuments,
  initialBrandingByWorkspace,
}: {
  open: boolean;
  onClose: () => void;
  transaction: TransactionRecord;
  savedDocuments: (
    | DocumentMetadataRecord
    | { id: string; title: string; fileName: string; fileSizeBytes: number; mimeType?: string }
  )[];
  initialBrandingByWorkspace?: Record<string, WorkspaceVoucherBranding>;
}) {
  const router = useRouter();
  const { user, workspaces, r2Configured } = useWorkspace();

  const companyWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind === "company"),
    [workspaces],
  );
  const personalWorkspace = React.useMemo(
    () => workspaces.find((w) => w.kind === "personal") ?? null,
    [workspaces],
  );

  const [brandingMap, setBrandingMap] = React.useState<
    Record<string, WorkspaceVoucherBranding>
  >(() => initialBrandingByWorkspace ?? {});
  const [loadingBranding, setLoadingBranding] = React.useState(
    () => !initialBrandingByWorkspace,
  );

  const [identityMode, setIdentityMode] = React.useState<VoucherIdentityMode>(
    () =>
      transaction.workspaceKind === "personal" || companyWorkspaces.length === 0
        ? "personal"
        : "company",
  );
  const [selectedCompanyWsId, setSelectedCompanyWsId] = React.useState(() =>
    transaction.workspaceKind === "company"
      ? transaction.workspaceId
      : (companyWorkspaces[0]?.id ?? ""),
  );

  // Saved image documents belonging to this transaction
  const savedImageDocs: SavedProofItem[] = React.useMemo(
    () =>
      savedDocuments
        .filter((d) =>
          isProofImageMimeOrFileName(
            "mimeType" in d ? d.mimeType : undefined,
            d.fileName,
          ),
        )
        .map((d) => ({
          id: d.id,
          title: d.title,
          fileName: d.fileName,
          mimeType: "mimeType" in d ? d.mimeType : undefined,
        })),
    [savedDocuments],
  );

  const [selectedSavedDocIds, setSelectedSavedDocIds] = React.useState<
    Set<string>
  >(() => new Set(savedImageDocs.map((d) => d.id)));
  const [sessionProofs, setSessionProofs] = React.useState<SessionProofItem[]>(
    [],
  );
  const [uploadingProofs, setUploadingProofs] = React.useState(false);
  const [generating, setGenerating] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [infoMsg, setInfoMsg] = React.useState<string | null>(null);

  // Revoke object URLs on unmount or clear
  React.useEffect(() => {
    return () => {
      for (const item of sessionProofs) {
        URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, [sessionProofs]);

  // Lazily refresh workspace voucher branding when dialog opens
  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/workspace/voucher-branding", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { brandingByWorkspace?: Record<string, WorkspaceVoucherBranding> } | null) => {
        if (!cancelled && json?.brandingByWorkspace) {
          setBrandingMap(json.brandingByWorkspace);
        }
      })
      .catch(() => {
        // Non-fatal: falls back to workspace name & owner profile
      })
      .finally(() => {
        if (!cancelled) setLoadingBranding(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const chosenCompanyWs =
    companyWorkspaces.find((w) => w.id === selectedCompanyWsId) ??
    companyWorkspaces[0] ??
    null;

  const resolvedIdentity = resolveVoucherIdentity({
    mode: identityMode,
    companyWorkspace: chosenCompanyWs,
    branding:
      identityMode === "company"
        ? chosenCompanyWs
          ? brandingMap[chosenCompanyWs.id]
          : null
        : personalWorkspace
          ? brandingMap[personalWorkspace.id]
          : null,
    ownerFullName: user.fullName,
    ownerEmail: user.email,
  });

  const voucherNumber = formatVoucherNumber(
    transaction.id,
    transaction.transactionDate,
  );
  const amountWords = amountToIndianWords(transaction.amount);
  const activeSavedCount = savedImageDocs.filter((d) =>
    selectedSavedDocIds.has(d.id),
  ).length;
  const totalAttachedProofs = activeSavedCount + sessionProofs.length;

  async function handleSelectProofFiles(
    e: React.ChangeEvent<HTMLInputElement>,
  ) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0 || !transaction) return;

    setErrorMsg(null);
    setInfoMsg(null);

    for (const file of files) {
      const check = validateVoucherProofImageFile(file);
      if (!check.ok) {
        setErrorMsg(check.error ?? "Invalid image file.");
        return;
      }
    }

    if (r2Configured) {
      setUploadingProofs(true);
      const uploadedIds: string[] = [];
      const failures: string[] = [];

      for (const file of files) {
        const up = await uploadDocumentToR2Client({
          workspaceId: transaction.workspaceId,
          category: "payment_proofs",
          title: `Payment Proof: ${transaction.purpose}`,
          file,
          personId: transaction.personId,
          transactionId: transaction.id,
          projectId: transaction.projectId,
        });
        if (up.ok && up.documentId) {
          uploadedIds.push(up.documentId);
        } else {
          failures.push(`${file.name}: ${up.error ?? "upload failed"}`);
        }
      }

      setUploadingProofs(false);
      if (uploadedIds.length > 0) {
        setSelectedSavedDocIds((prev) => {
          const next = new Set(prev);
          uploadedIds.forEach((id) => next.add(id));
          return next;
        });
        invalidateModulesForDomain("document");
        invalidateModulesForDomain("transaction");
        router.refresh();
      }
      if (failures.length > 0) {
        setErrorMsg(
          `Proof upload failed (${failures.join("; ")}). The saved Money Out transaction remains intact.`,
        );
      } else if (uploadedIds.length > 0) {
        setInfoMsg(
          `${uploadedIds.length} payment proof image${uploadedIds.length === 1 ? "" : "s"} uploaded to private storage.`,
        );
      }
      return;
    }

    // Persistent R2 storage is not configured: keep strictly in browser memory for this PDF export
    const added: SessionProofItem[] = files.map((file) => ({
      localId: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setSessionProofs((prev) => [...prev, ...added]);
    setInfoMsg(
      "Added for this session's PDF export only. Persistent cloud storage (Cloudflare R2) is not configured yet, so these images are not permanently saved.",
    );
  }

  function removeSessionProof(localId: string) {
    setSessionProofs((prev) => {
      const target = prev.find((p) => p.localId === localId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.localId !== localId);
    });
  }

  function toggleSavedDoc(docId: string) {
    setSelectedSavedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }

  async function handleGeneratePdf() {
    if (!transaction || generating) return;
    setGenerating(true);
    setErrorMsg(null);

    try {
      const proofImages: VoucherProofImageInput[] = [];

      // 1. Fetch selected persistent R2 image proofs via authenticated same-origin stream
      for (const doc of savedImageDocs) {
        if (!selectedSavedDocIds.has(doc.id)) continue;
        const res = await fetch(`/api/documents/${doc.id}/content`, {
          cache: "no-store",
        });
        if (!res.ok) {
          throw new Error(
            `Could not retrieve attached proof "${doc.title || doc.fileName}" for PDF embedding.`,
          );
        }
        const blob = await res.blob();
        const normalized = await normalizeProofBlobToPdfImage({
          blob,
          fileName: doc.fileName,
          title: doc.title,
        });
        proofImages.push(normalized);
      }

      // 2. Include any session-only proof images attached right now
      for (const item of sessionProofs) {
        const normalized = await normalizeProofBlobToPdfImage({
          blob: item.file,
          fileName: item.file.name,
          title: item.file.name,
        });
        proofImages.push(normalized);
      }

      const { bytes, voucherNumber: generatedNo, pageCount } =
        await generatePaymentVoucherPdfBytes({
          transaction,
          identity: resolvedIdentity,
          preparedByName: user.fullName || user.email || "Owner",
          proofImages,
        });

      downloadPdfBytes(bytes, `Payment-Voucher-${generatedNo}.pdf`);
      setInfoMsg(
        `Downloaded Payment-Voucher-${generatedNo}.pdf (${pageCount} A4 ${pageCount === 1 ? "page" : "pages"}).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Unable to generate Payment Voucher PDF.",
      );
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader className="border-b border-[var(--border)] pb-3">
          <DialogTitle className="flex items-center gap-2">
            <FileDown className="h-4 w-4 text-[var(--foreground)]" />
            Generate Payment Voucher
          </DialogTitle>
          <DialogDescription>
            Expense Payment Voucher generated directly from saved transaction{" "}
            <span className="font-mono font-semibold text-[var(--foreground)]">
              {voucherNumber}
            </span>
            . Never alters transaction amounts or workspace ownership.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[75dvh] space-y-4 overflow-y-auto p-5 pt-4 text-xs">
          {/* Voucher Identity Selector */}
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--foreground)]">
                1. Voucher Identity Header
              </span>
              <Link
                href="/settings?tab=workspaces"
                className="text-[11px] font-medium text-[var(--net-text)] hover:underline"
              >
                Edit branding in Settings
              </Link>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={companyWorkspaces.length === 0}
                onClick={() => setIdentityMode("company")}
                className={cn(
                  "flex items-center justify-between rounded-[12px] border px-3 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-50",
                  identityMode === "company"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                <span className="flex items-center gap-2 font-semibold">
                  <Building2 className="h-4 w-4 shrink-0" />
                  Company Voucher
                </span>
                {identityMode === "company" && <Check className="h-3.5 w-3.5" />}
              </button>

              <button
                type="button"
                onClick={() => setIdentityMode("personal")}
                className={cn(
                  "flex items-center justify-between rounded-[12px] border px-3 py-2.5 text-left transition-colors cursor-pointer",
                  identityMode === "personal"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                <span className="flex items-center gap-2 font-semibold">
                  <User className="h-4 w-4 shrink-0" />
                  Personal Voucher
                </span>
                {identityMode === "personal" && <Check className="h-3.5 w-3.5" />}
              </button>
            </div>

            {identityMode === "company" && companyWorkspaces.length > 0 && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--muted-foreground)]">
                  Select Company Branding (does not move saved ledger record)
                </label>
                <select
                  value={selectedCompanyWsId}
                  onChange={(e) => setSelectedCompanyWsId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {companyWorkspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Resolved Identity Preview */}
            <div className="flex items-start gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
              {resolvedIdentity.mode === "company" &&
              resolvedIdentity.logoDataUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={resolvedIdentity.logoDataUrl}
                  alt="Company logo"
                  className="h-11 w-11 shrink-0 rounded-lg border border-[var(--border)] bg-white object-contain p-1"
                />
              ) : (
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted-foreground)]">
                  {resolvedIdentity.mode === "personal" ? (
                    <Lock className="h-4 w-4" />
                  ) : (
                    <Building2 className="h-4 w-4" />
                  )}
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[var(--foreground)]">
                    {resolvedIdentity.headerTitle}
                  </span>
                  {loadingBranding && (
                    <Loader2 className="h-3 w-3 animate-spin text-[var(--muted-foreground)]" />
                  )}
                </div>
                {resolvedIdentity.address && (
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    {resolvedIdentity.address}
                  </p>
                )}
                {(resolvedIdentity.phone ||
                  resolvedIdentity.email ||
                  resolvedIdentity.gstin) && (
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    {[
                      resolvedIdentity.phone,
                      resolvedIdentity.email,
                      resolvedIdentity.gstin
                        ? `GSTIN: ${resolvedIdentity.gstin}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Saved Transaction Summary (Read-only Proof of Source) */}
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[var(--foreground)]">
                2. Page 1 Voucher Data (Saved Record)
              </span>
              <Badge variant="neutral">
                {totalAttachedProofs > 0
                  ? `${1 + Math.ceil(totalAttachedProofs / 2)} A4 Pages`
                  : "1 A4 Page"}
              </Badge>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
              <div>
                <div className="text-[var(--muted-foreground)]">Paid To</div>
                <div className="font-semibold text-[var(--foreground)] truncate">
                  {transaction.personName ?? "General Expense"}
                </div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Amount</div>
                <div className="font-semibold tabular-nums text-[var(--money-out-text)]">
                  {formatCurrency(transaction.amount)}
                </div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Method</div>
                <div className="font-medium text-[var(--foreground)] uppercase">
                  {transaction.paymentMethod.replace("_", " ")}
                </div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Reference</div>
                <div className="font-medium text-[var(--foreground)] truncate">
                  {transaction.referenceNumber || "—"}
                </div>
              </div>
            </div>
            <p className="rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--foreground)]">
              <strong>In Words:</strong> {amountWords}
            </p>
          </div>

          {/* Page 2+ Payment Proof / Supporting Document */}
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/35 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-[var(--foreground)]">
                  3. Page 2 — Payment Screenshot / Proof (Optional)
                </div>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  JPG, JPEG, PNG, or WEBP. Preserved at original aspect ratio without cropping.
                </p>
              </div>
              <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]">
                {uploadingProofs ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5" />
                )}
                Attach Proof Image
                <input
                  type="file"
                  multiple
                  accept=".jpg,.jpeg,.png,.webp"
                  disabled={uploadingProofs}
                  onChange={handleSelectProofFiles}
                  className="sr-only"
                />
              </label>
            </div>

            {!r2Configured && (
              <p className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3 py-2 text-[11px] text-[var(--pending-text)]">
                Cloudflare R2 persistent storage is not configured yet. Images attached here are embedded in your PDF export now, but are <strong>not saved permanently</strong>.
              </p>
            )}

            {savedImageDocs.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                  Saved Proof Attachments ({savedImageDocs.length})
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {savedImageDocs.map((doc) => {
                    const checked = selectedSavedDocIds.has(doc.id);
                    return (
                      <label
                        key={doc.id}
                        className={cn(
                          "flex items-center gap-2.5 rounded-xl border p-2 cursor-pointer transition-colors",
                          checked
                            ? "border-[var(--primary)] bg-[var(--surface)]"
                            : "border-[var(--border)] bg-[var(--surface-subtle)] opacity-70",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSavedDoc(doc.id)}
                        />
                        {r2Configured && (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={`/api/documents/${doc.id}/content`}
                            alt={doc.title}
                            className="h-10 w-10 shrink-0 rounded-md border border-[var(--border)] object-contain bg-white"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-[var(--foreground)]">
                            {doc.title}
                          </div>
                          <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                            {doc.fileName}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {sessionProofs.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                  Session-Only Images ({sessionProofs.length} · included in PDF only)
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {sessionProofs.map((item) => (
                    <div
                      key={item.localId}
                      className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="h-10 w-10 shrink-0 rounded-md border border-[var(--border)] object-contain bg-white"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-[var(--foreground)]">
                          {item.file.name}
                        </div>
                        <div className="text-[10px] text-[var(--pending-text)]">
                          Temporary (not stored in cloud)
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeSessionProof(item.localId)}
                        aria-label={`Remove ${item.file.name}`}
                        className="rounded-md p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--money-out-text)] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {infoMsg && (
            <p className="rounded-[12px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]">
              {infoMsg}
            </p>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] pt-3">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={generating || uploadingProofs}
              onClick={handleGeneratePdf}
            >
              {generating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileDown className="h-3.5 w-3.5" />
              )}
              {generating ? "Building A4 PDF..." : "Generate Payment Voucher"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

