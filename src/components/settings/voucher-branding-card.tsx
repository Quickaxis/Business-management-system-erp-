"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Building2, ImagePlus, Loader2, Lock, Trash2 } from "lucide-react";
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

export function VoucherBrandingCard({
  initialBrandingByWorkspace,
}: {
  initialBrandingByWorkspace: Record<string, WorkspaceVoucherBranding>;
}) {
  const router = useRouter();
  const { workspaces } = useWorkspace();
  const editableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const [brandingMap, setBrandingMap] = React.useState<
    Record<string, WorkspaceVoucherBranding>
  >(initialBrandingByWorkspace);
  const [selectedWsId, setSelectedWsId] = React.useState(
    () => editableWorkspaces[0]?.id ?? "",
  );

  const activeWs = editableWorkspaces.find((w) => w.id === selectedWsId);
  const current = brandingMap[selectedWsId] ?? {
    workspaceId: selectedWsId,
    legalOrDisplayName: null,
    address: null,
    phone: null,
    email: null,
    gstin: null,
    logoDataUrl: null,
  };

  const [displayName, setDisplayName] = React.useState(
    current.legalOrDisplayName ?? "",
  );
  const [address, setAddress] = React.useState(current.address ?? "");
  const [phone, setPhone] = React.useState(current.phone ?? "");
  const [email, setEmail] = React.useState(current.email ?? "");
  const [gstin, setGstin] = React.useState(current.gstin ?? "");
  const [logoDataUrl, setLogoDataUrl] = React.useState<string | null>(
    current.logoDataUrl,
  );
  const [saving, setSaving] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  function handleWorkspaceChange(nextId: string) {
    setSelectedWsId(nextId);
    const next = brandingMap[nextId];
    setDisplayName(next?.legalOrDisplayName ?? "");
    setAddress(next?.address ?? "");
    setPhone(next?.phone ?? "");
    setEmail(next?.email ?? "");
    setGstin(next?.gstin ?? "");
    setLogoDataUrl(next?.logoDataUrl ?? null);
    setStatusMsg(null);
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
    if (!selectedWsId || saving) return;
    setSaving(true);
    setStatusMsg(null);

    const isPersonal = activeWs?.kind === "personal";
    const res = await updateWorkspaceVoucherBrandingAction({
      workspaceId: selectedWsId,
      legalOrDisplayName: displayName,
      address,
      phone,
      email,
      gstin: isPersonal ? null : gstin,
      logoDataUrl: isPersonal ? null : logoDataUrl,
    });

    setSaving(false);
    if (res.status === "error" || !res.data) {
      setStatusMsg({
        type: "error",
        text: res.message ?? "Unable to save voucher branding.",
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
      text: "Payment voucher branding saved.",
    });
  }

  if (editableWorkspaces.length === 0) return null;
  const isPersonal = activeWs?.kind === "personal";

  return (
    <Card>
      <CardHeader className="border-b border-[var(--border)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Payment Voucher Identity &amp; Branding</CardTitle>
            <CardDescription>
              Optional header details used when generating Money Out Payment Voucher PDFs. Blank fields are omitted cleanly — nothing is ever fabricated.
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

      <CardContent className="pt-4">
        <form onSubmit={handleSubmit} className="space-y-4 max-w-2xl">
          <div>
            <label
              htmlFor="branding-workspace-select"
              className="mb-1.5 block text-xs font-medium text-[var(--foreground)]"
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

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                {isPersonal
                  ? "Display Name (optional)"
                  : "Legal / Voucher Company Name"}
              </label>
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={activeWs?.name ?? "Enter display name"}
              />
            </div>

            {!isPersonal && (
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  GSTIN (optional)
                </label>
                <Input
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  maxLength={15}
                  placeholder="15-character GSTIN"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Contact Phone (optional)
              </label>
              <Input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Office or contact phone"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Contact Email (optional)
              </label>
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Accounts or contact email"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
              Registered / Billing Address (optional)
            </label>
            <Textarea
              rows={2}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Street, city, state, PIN"
            />
          </div>

          {!isPersonal && (
            <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-[var(--foreground)]">
                    Company Logo (optional)
                  </div>
                  <p className="text-[11px] text-[var(--muted-foreground)]">
                    PNG, JPG, or WEBP. Automatically scaled with preserved aspect ratio for A4 vouchers.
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
              {logoDataUrl && (
                <div className="flex items-center gap-3 pt-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={logoDataUrl}
                    alt="Company logo preview"
                    className="h-14 w-14 rounded-lg border border-[var(--border)] bg-white object-contain p-1"
                  />
                  <span className="text-[11px] text-[var(--muted-foreground)]">
                    Embedded cleanly into Company Voucher PDF headers.
                  </span>
                </div>
              )}
            </div>
          )}

          {statusMsg && (
            <p
              className={
                statusMsg.type === "error"
                  ? "rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]"
                  : "rounded-[12px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]"
              }
            >
              {statusMsg.text}
            </p>
          )}

          <div className="flex justify-end border-t border-[var(--border)] pt-3">
            <Button type="submit" size="sm" disabled={saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Voucher Branding
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

