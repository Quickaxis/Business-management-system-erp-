"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Building2,
  CheckCircle2,
  ImagePlus,
  Loader2,
  Lock,
  Trash2,
} from "lucide-react";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/context/workspace-context";
import { updateWorkspaceVoucherBrandingAction } from "@/lib/actions/business-actions";
import { normalizeLogoFileToDataUrl } from "@/lib/finance/voucher-image-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import type { WorkspaceVoucherBranding } from "@/types/workspace";

function getMonogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "BO";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
}

export function VoucherBrandingCard({
  initialBrandingByWorkspace,
  initialSelectedWorkspaceId,
  onDirtyChange,
}: {
  initialBrandingByWorkspace: Record<string, WorkspaceVoucherBranding>;
  initialSelectedWorkspaceId?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const { user, workspaces } = useWorkspace();
  const editableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const [brandingMap, setBrandingMap] = React.useState<
    Record<string, WorkspaceVoucherBranding>
  >(initialBrandingByWorkspace);
  const [selectedWsId, setSelectedWsId] = React.useState(() => {
    if (
      initialSelectedWorkspaceId &&
      editableWorkspaces.some((w) => w.id === initialSelectedWorkspaceId)
    ) {
      return initialSelectedWorkspaceId;
    }
    return (
      editableWorkspaces.find((w) => w.kind === "company")?.id ??
      editableWorkspaces[0]?.id ??
      ""
    );
  });

  const activeWs = editableWorkspaces.find((w) => w.id === selectedWsId);
  const current = React.useMemo<WorkspaceVoucherBranding>(
    () =>
      brandingMap[selectedWsId] ?? {
        workspaceId: selectedWsId,
        legalOrDisplayName: null,
        address: null,
        phone: null,
        email: null,
        website: null,
        gstin: null,
        signatoryName: null,
        logoDataUrl: null,
      },
    [brandingMap, selectedWsId],
  );

  const [displayName, setDisplayName] = React.useState(
    current.legalOrDisplayName ?? "",
  );
  const [address, setAddress] = React.useState(current.address ?? "");
  const [phone, setPhone] = React.useState(current.phone ?? "");
  const [email, setEmail] = React.useState(current.email ?? "");
  const [website, setWebsite] = React.useState(current.website ?? "");
  const [gstin, setGstin] = React.useState(current.gstin ?? "");
  const [signatoryName, setSignatoryName] = React.useState(
    current.signatoryName ?? "",
  );
  const [logoDataUrl, setLogoDataUrl] = React.useState<string | null>(
    current.logoDataUrl,
  );
  const [saving, setSaving] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const isPersonal = activeWs?.kind === "personal";

  const isDirty = React.useMemo(() => {
    const norm = (v: string | null | undefined) => (v ?? "").trim();
    if (norm(displayName) !== norm(current.legalOrDisplayName)) return true;
    if (norm(address) !== norm(current.address)) return true;
    if (norm(phone) !== norm(current.phone)) return true;
    if (norm(email) !== norm(current.email)) return true;
    if (!isPersonal) {
      if (norm(website) !== norm(current.website)) return true;
      if (norm(gstin).toUpperCase() !== norm(current.gstin).toUpperCase()) return true;
      if (norm(signatoryName) !== norm(current.signatoryName)) return true;
      if ((logoDataUrl ?? null) !== (current.logoDataUrl ?? null)) return true;
    }
    return false;
  }, [
    displayName,
    address,
    phone,
    email,
    website,
    gstin,
    signatoryName,
    logoDataUrl,
    current,
    isPersonal,
  ]);

  React.useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  function applyWorkspaceValues(nextId: string) {
    setSelectedWsId(nextId);
    const next = brandingMap[nextId];
    setDisplayName(next?.legalOrDisplayName ?? "");
    setAddress(next?.address ?? "");
    setPhone(next?.phone ?? "");
    setEmail(next?.email ?? "");
    setWebsite(next?.website ?? "");
    setGstin(next?.gstin ?? "");
    setSignatoryName(next?.signatoryName ?? "");
    setLogoDataUrl(next?.logoDataUrl ?? null);
    setStatusMsg(null);
  }

  function handleWorkspaceChange(nextId: string) {
    if (
      isDirty &&
      typeof window !== "undefined" &&
      !window.confirm(
        "You have unsaved branding changes for this workspace. Switch anyway?",
      )
    ) {
      return;
    }
    applyWorkspaceValues(nextId);
  }

  async function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg(null);
    try {
      const dataUrl = await normalizeLogoFileToDataUrl(file);
      setLogoDataUrl(dataUrl);
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Could not process logo.",
      });
    }
    e.target.value = "";
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedWsId || saving || !isDirty) return;
    setSaving(true);
    setStatusMsg(null);

    const res = await updateWorkspaceVoucherBrandingAction({
      workspaceId: selectedWsId,
      legalOrDisplayName: displayName,
      address,
      phone,
      email,
      website: isPersonal ? null : website,
      signatoryName: isPersonal ? null : signatoryName,
      gstin: isPersonal ? null : gstin,
      logoDataUrl: isPersonal ? null : logoDataUrl,
    });

    setSaving(false);
    if (res.status === "error" || !res.data) {
      setStatusMsg({
        type: "error",
        text: res.message ?? "Unable to save branding settings.",
      });
      return;
    }

    setBrandingMap((prev) => ({
      ...prev,
      [selectedWsId]: res.data!,
    }));
    invalidateModulesForDomain("workspace");
    router.refresh();
    setStatusMsg({
      type: "success",
      text: isPersonal
        ? "Personal identity saved."
        : "Company branding saved.",
    });
  }

  if (editableWorkspaces.length === 0) return null;

  const previewIssuerName = isPersonal
    ? displayName.trim() || user.fullName.trim() || user.email || "Account Holder"
    : displayName.trim() || activeWs?.name || "Company Workspace";
  const previewSubline = [
    phone.trim(),
    email.trim(),
    !isPersonal ? website.trim() : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="border-b border-[var(--border)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <span>{isPersonal ? "Personal Identity" : "Company Branding"}</span>
                {isDirty && (
                  <Badge variant="warning" className="text-[10px]">
                    Unsaved changes
                  </Badge>
                )}
              </CardTitle>
              <CardDescription>
                {isPersonal
                  ? "Configure your personal display name and optional contact details for General (Personal) Payment Vouchers and Receipts."
                  : "Upload each company's logo and optional business details for Payment Vouchers and Payment Receipts."}
              </CardDescription>
            </div>
            {activeWs && (
              <Badge variant={isPersonal ? "info" : "yellow"}>
                {isPersonal ? (
                  <Lock className="h-3 w-3" />
                ) : (
                  <Building2 className="h-3 w-3" />
                )}
                {isPersonal ? "Personal" : "Company"}
              </Badge>
            )}
          </div>
        </CardHeader>

        <CardContent className="pt-5">
          <form onSubmit={handleSubmit} className="space-y-5">
            {/* Workspace Selector */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 p-3.5">
              <label
                htmlFor="branding-workspace-select"
                className="mb-1.5 block text-xs font-semibold text-[var(--foreground)]"
              >
                Configure Identity For
              </label>
              <select
                id="branding-workspace-select"
                value={selectedWsId}
                onChange={(e) => handleWorkspaceChange(e.target.value)}
                className={SELECT_CONTROL_CLASS}
              >
                {editableWorkspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.kind === "personal" ? "Personal" : "Company"})
                  </option>
                ))}
              </select>
            </div>

            {isPersonal ? (
              /* PERSONAL IDENTITY SECTION */
              <div className="space-y-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--foreground)]">
                    Personal Identity
                  </h3>
                  <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                    Used on General (Personal) Payment Vouchers and Payment Receipts. Company logos and GSTIN are not used for General.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Personal Display Name (optional)
                    </label>
                    <Input
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={user.fullName || "Your full name"}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Contact Phone (optional)
                    </label>
                    <Input
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="Contact phone"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Contact Email (optional)
                    </label>
                    <Input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={user.email || "Contact email"}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Registered / Billing Address (optional)
                    </label>
                    <Input
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="Street, city, state, PIN"
                    />
                  </div>
                </div>
              </div>
            ) : (
              /* COMPANY BRANDING: TWO CLEAN SECTIONS */
              <div className="space-y-4">
                <div className="space-y-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--foreground)]">
                      Company Identity
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                      Primary company name and logo embedded on this company&apos;s Payment Vouchers and Payment Receipts.
                    </p>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Legal / Voucher Company Name
                    </label>
                    <Input
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={activeWs?.name ?? "Enter company name"}
                    />
                  </div>

                  <div className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/40 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-medium text-[var(--foreground)]">
                          Company Logo
                        </div>
                        <p className="text-[11px] text-[var(--muted-foreground)]">
                          PNG, JPG, JPEG, or WebP. Scaled cleanly for A4 PDF headers.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]">
                          <ImagePlus className="h-3.5 w-3.5" />
                          {logoDataUrl ? "Replace Logo" : "Upload Logo"}
                          <input
                            type="file"
                            accept=".png,.jpg,.jpeg,.webp"
                            onChange={handleLogoChange}
                            className="sr-only"
                          />
                        </label>
                        {logoDataUrl && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setLogoDataUrl(null)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </Button>
                        )}
                      </div>
                    </div>

                    {logoDataUrl ? (
                      <div className="flex items-center gap-3 pt-1">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={logoDataUrl}
                          alt="Company logo preview"
                          className="h-14 w-14 rounded-lg border border-[var(--border)] bg-white object-contain p-1"
                        />
                        <span className="text-[11px] text-[var(--muted-foreground)]">
                          Active logo preview for {activeWs?.name}.
                        </span>
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        No logo uploaded yet. A clean monogram ({getMonogram(previewIssuerName)}) is used until you upload one.
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div>
                    <h3 className="text-xs font-semibold text-[var(--foreground)]">
                      Business Information (Optional)
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                      Only saved fields appear on Payment Vouchers and Payment Receipts. Blank fields are omitted.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        GSTIN
                      </label>
                      <Input
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                        maxLength={15}
                        placeholder="15-character GSTIN"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Contact Phone
                      </label>
                      <Input
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="Office or contact phone"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Contact Email
                      </label>
                      <Input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Accounts or contact email"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Website
                      </label>
                      <Input
                        value={website}
                        onChange={(e) => setWebsite(e.target.value)}
                        placeholder="https://company.com"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Authorized Signatory Name
                      </label>
                      <Input
                        value={signatoryName}
                        onChange={(e) => setSignatoryName(e.target.value)}
                        placeholder="Signatory name for footer"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                        Registered / Billing Address
                      </label>
                      <Textarea
                        rows={2}
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="Street, city, state, PIN"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* LIVE VISUAL IDENTITY PREVIEW */}
            <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/35 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--foreground)]">
                  Live Document Identity Preview
                </span>
                <span className="text-[11px] text-[var(--muted-foreground)]">
                  Payment Receipt &amp; Payment Voucher Header
                </span>
              </div>

              <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)]">
                  <div className="flex items-center gap-3 p-3.5">
                    {!isPersonal && logoDataUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={logoDataUrl}
                        alt="Live branding preview"
                        className="h-11 w-11 shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1"
                      />
                    ) : (
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#17336B] text-sm font-bold text-white">
                        {getMonogram(previewIssuerName)}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-slate-900">
                        {previewIssuerName}
                      </div>
                      {previewSubline && (
                        <div className="truncate text-[11px] text-slate-500">
                          {previewSubline}
                        </div>
                      )}
                      {!isPersonal && gstin.trim() && (
                        <div className="text-[10px] font-medium text-[#17336B]">
                          GSTIN: {gstin.trim()}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="bg-[#17336B] px-5 py-4 text-right text-white">
                    <div className="text-xs font-bold tracking-wide">
                      PAYMENT RECEIPT / VOUCHER
                    </div>
                    <div className="text-[10px] text-[#5EC2E6]">
                      {isPersonal ? "RECEIVED BY / PAID BY" : "COMPANY ACCOUNT"}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {statusMsg && (
              <div
                className={
                  statusMsg.type === "error"
                    ? "rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]"
                    : "flex items-center gap-2 rounded-[12px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]"
                }
              >
                {statusMsg.type === "success" && (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{statusMsg.text}</span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
              <span className="text-[11px] text-[var(--muted-foreground)]">
                {isDirty ? "You have unsaved changes." : "All changes saved."}
              </span>
              <Button type="submit" size="sm" disabled={saving || !isDirty}>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Changes
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
