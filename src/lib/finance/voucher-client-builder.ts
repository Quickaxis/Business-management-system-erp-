"use client";

import type {
  TransactionRecord,
  Workspace,
  WorkspaceVoucherBranding,
} from "@/types/workspace";
import {
  buildTransactionReceiptFileName,
  resolveVoucherIdentity,
  type VoucherIdentityMode,
} from "./voucher";
import {
  generatePaymentReceiptPdfBytes,
  generatePaymentVoucherPdfBytes,
  type VoucherProofImageInput,
} from "./voucher-pdf";

export async function fetchWorkspaceVoucherBranding(
  workspaceId: string,
): Promise<WorkspaceVoucherBranding | null> {
  try {
    const res = await fetch(
      `/api/workspace/voucher-branding?workspaceId=${encodeURIComponent(workspaceId)}`,
      { cache: "no-store" },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      branding?: WorkspaceVoucherBranding | null;
      brandingByWorkspace?: Record<string, WorkspaceVoucherBranding>;
    };
    return json.branding ?? json.brandingByWorkspace?.[workspaceId] ?? null;
  } catch {
    return null;
  }
}

export async function buildBrandedTransactionPdf({
  transaction,
  workspaces,
  user,
  brandingOverride,
  identityModeOverride,
  companyWorkspaceOverride,
  proofImages,
}: {
  transaction: TransactionRecord;
  workspaces: Workspace[];
  user: { fullName: string; email?: string | null };
  brandingOverride?: WorkspaceVoucherBranding | null;
  identityModeOverride?: VoucherIdentityMode;
  companyWorkspaceOverride?: Workspace | null;
  proofImages?: VoucherProofImageInput[];
}) {
  const txWorkspace =
    workspaces.find((w) => w.id === transaction.workspaceId) ?? null;
  const mode: VoucherIdentityMode =
    identityModeOverride ??
    (txWorkspace?.kind === "company" || transaction.workspaceKind === "company"
      ? "company"
      : "personal");

  const targetCompanyWs =
    mode === "company"
      ? companyWorkspaceOverride ??
        (txWorkspace?.kind === "company" ? txWorkspace : null)
      : null;

  const targetBrandingWsId =
    mode === "company"
      ? targetCompanyWs?.id ?? transaction.workspaceId
      : txWorkspace?.id ?? transaction.workspaceId;

  const branding =
    brandingOverride !== undefined
      ? brandingOverride
      : await fetchWorkspaceVoucherBranding(targetBrandingWsId);

  const identity = resolveVoucherIdentity({
    mode,
    companyWorkspace: targetCompanyWs,
    branding,
    ownerFullName: user.fullName,
    ownerEmail: user.email,
  });

  const preparedByName =
    user.fullName?.trim() || user.email?.trim() || identity.headerTitle;

  const isMoneyIn = transaction.direction === "in";
  if (isMoneyIn) {
    const out = await generatePaymentReceiptPdfBytes({
      transaction,
      identity,
      preparedByName,
      proofImages,
    });
    const fileName = buildTransactionReceiptFileName(
      transaction,
      out.receiptNumber,
    );
    const file = new File([Uint8Array.from(out.bytes)], fileName, {
      type: "application/pdf",
    });
    return {
      file,
      bytes: out.bytes,
      documentNumber: out.receiptNumber,
      label: "Payment Receipt",
      fileName,
      pageCount: out.pageCount,
      identity,
    };
  }

  const out = await generatePaymentVoucherPdfBytes({
    transaction,
    identity,
    preparedByName,
    proofImages,
  });
  const fileName = buildTransactionReceiptFileName(
    transaction,
    out.voucherNumber,
  );
  const file = new File([Uint8Array.from(out.bytes)], fileName, {
    type: "application/pdf",
  });
  return {
    file,
    bytes: out.bytes,
    documentNumber: out.voucherNumber,
    label: "Payment Voucher",
    fileName,
    pageCount: out.pageCount,
    identity,
  };
}
