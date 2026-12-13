"use client";

import * as React from "react";
import {
  AlertCircle,
  Building2,
  ChevronDown,
  ChevronUp,
  Link2,
  Lock,
  UserPlus,
  X,
} from "lucide-react";
import { resolveDefaultDestinationWorkspaceId } from "@/components/workspace/workspace-destination-field";
import {
  createPersonAction,
  linkPersonToWorkspaceAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { SpeakToFillButton } from "@/components/ui/speak-to-fill-button";
import { mergeSpokenText } from "@/lib/mobile/voice-input";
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
  normalizeMobileNumber,
  PERSON_ROLE_LABELS,
  PERSON_ROLES,
} from "@/lib/validation/business-constants";
import type { PersonRole, Workspace } from "@/types/workspace";

const ROLE_LABELS = PERSON_ROLE_LABELS;

const COUNTRY_CODES = ["+91", "+971", "+1", "+44", "+65", "+61"] as const;

interface CentralPersonCandidate {
  id: string;
  workspaceId: string;
  fullName: string;
  mobile: string | null;
  email: string | null;
  city: string | null;
}

interface AddPersonModalProps {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  onSaved?: (person: {
    id: string;
    fullName: string;
    workspaceId?: string;
    mobile?: string | null;
    email?: string | null;
    city?: string | null;
    businessName?: string | null;
    roles?: PersonRole[];
    workspaceIds?: string[];
  }) => void;
}

export function AddPersonModal({
  open,
  onClose,
  workspaces,
  activeWorkspace,
  onSaved,
}: AddPersonModalProps) {
  const selectableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  // Section A: Contact Identity
  const [fullName, setFullName] = React.useState("");
  const [countryCode, setCountryCode] = React.useState("+91");
  const [mobile, setMobile] = React.useState("");
  const [alternatePhone, setAlternatePhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [city, setCity] = React.useState("");
  const [address, setAddress] = React.useState("");

  // Section B: Roles & Company/General Associations (NO default Customer role)
  const [selectedWorkspaceIds, setSelectedWorkspaceIds] = React.useState<string[]>(
    () => {
      const def = resolveDefaultDestinationWorkspaceId(
        workspaces,
        activeWorkspace,
      );
      return def ? [def] : [];
    },
  );
  const [roles, setRoles] = React.useState<PersonRole[]>([]);

  // Section C: Collapsible Advanced Details
  const [showAdvanced, setShowAdvanced] = React.useState(false);
  const [businessName, setBusinessName] = React.useState("");
  const [gstin, setGstin] = React.useState("");
  const [tagsText, setTagsText] = React.useState("");
  const [generalNotes, setGeneralNotes] = React.useState("");
  const [companyNotes, setCompanyNotes] = React.useState("");

  // Duplicate detection & submission state
  const [centralPeople, setCentralPeople] = React.useState<CentralPersonCandidate[]>([]);
  const [confirmDifferentPerson, setConfirmDifferentPerson] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;

    let cancelled = false;
    fetch(`/api/people/quick-list?scope=central&activeKind=${activeWorkspace.kind}`)
      .then((r) => (r.ok ? r.json() : { people: [] }))
      .then((json: { people?: CentralPersonCandidate[] }) => {
        if (!cancelled) {
          setCentralPeople(json.people ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) setCentralPeople([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeWorkspace.kind]);

  const duplicateMatches = React.useMemo(() => {
    const normMob = normalizeMobileNumber(mobile);
    const trimmedName = fullName.trim().toLowerCase();
    if (!normMob && trimmedName.length < 3) return [];

    return centralPeople
      .filter((p) => {
        const pNorm = normalizeMobileNumber(p.mobile);
        if (normMob && pNorm && pNorm === normMob) return true;
        if (
          trimmedName.length >= 3 &&
          p.fullName.toLowerCase().includes(trimmedName)
        ) {
          return true;
        }
        return false;
      })
      .slice(0, 3);
  }, [centralPeople, fullName, mobile]);

  const exactMobileMatches = React.useMemo(() => {
    const normMob = normalizeMobileNumber(mobile);
    if (!normMob) return [];
    return centralPeople.filter((p) => normalizeMobileNumber(p.mobile) === normMob);
  }, [centralPeople, mobile]);

  if (!open) return null;

  function resetForm() {
    setFullName("");
    setCountryCode("+91");
    setMobile("");
    setAlternatePhone("");
    setEmail("");
    setCity("");
    setAddress("");
    setRoles([]);
    setShowAdvanced(false);
    setBusinessName("");
    setGstin("");
    setTagsText("");
    setGeneralNotes("");
    setCompanyNotes("");
    setConfirmDifferentPerson(false);
    setError(null);
  }

  function toggleRole(role: PersonRole) {
    setRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role],
    );
  }

  function toggleWorkspace(wsId: string) {
    setSelectedWorkspaceIds((prev) =>
      prev.includes(wsId) ? prev.filter((id) => id !== wsId) : [...prev, wsId],
    );
  }

  async function handleLinkExisting(candidate: CentralPersonCandidate) {
    if (saving) return;
    const targetWsId =
      selectedWorkspaceIds[0] ??
      (activeWorkspace.kind !== "consolidated" ? activeWorkspace.id : "");

    if (!targetWsId) {
      setError("Select at least one company or Personal workspace to link this contact.");
      return;
    }

    setSaving(true);
    setError(null);

    const targets = selectedWorkspaceIds.length > 0 ? selectedWorkspaceIds : [targetWsId];
    for (const wsId of targets) {
      const res = await linkPersonToWorkspaceAction({
        personId: candidate.id,
        workspaceId: wsId,
        roles,
        companyNotes: companyNotes || null,
        tags: tagsText
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        isActive: true,
      });

      if (res.status === "error") {
        setError(res.message ?? "Unable to link contact.");
        setSaving(false);
        return;
      }
    }

    setSaving(false);
    resetForm();
    invalidateModulesForDomain("person");
    onSaved?.({ id: candidate.id, fullName: candidate.fullName });
    onClose();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (fullName.trim().length < 2) {
      setError("Full name must be at least 2 characters.");
      return;
    }

    if (selectedWorkspaceIds.length === 0) {
      setError("Select at least one company or Personal workspace.");
      return;
    }

    if (exactMobileMatches.length > 0 && !confirmDifferentPerson) {
      setError(
        "A contact with this mobile number already exists. Click 'Link existing' or confirm this is a separate person.",
      );
      return;
    }

    setSaving(true);
    const primaryWorkspaceId = selectedWorkspaceIds[0];
    const parsedTags = tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    const savedFullName = fullName.trim();
    const savedMobile = mobile.trim() || null;
    const savedEmail = email.trim() || null;
    const savedCity = city.trim() || null;
    const savedBusinessName = businessName.trim() || null;
    const savedRoles = [...roles];
    const savedWorkspaceIds = [...selectedWorkspaceIds];

    const res = await createPersonAction({
      workspaceId: primaryWorkspaceId,
      fullName: savedFullName,
      countryCode,
      mobile,
      alternatePhone,
      email,
      roles: savedRoles,
      address,
      city,
      notes: companyNotes || generalNotes,
      generalNotes,
      businessName,
      gstin,
      tags: parsedTags,
      confirmDifferentPerson,
      associations: savedWorkspaceIds.map((wsId) => ({
        workspaceId: wsId,
        roles: savedRoles,
        companyNotes: companyNotes || null,
        tags: parsedTags,
        isActive: true,
      })),
    });

    setSaving(false);

    if (res.status === "error" || !res.data) {
      setError(res.message ?? "Unable to save contact.");
      return;
    }

    resetForm();
    invalidateModulesForDomain("person");
    onSaved?.({
      ...res.data,
      workspaceId: primaryWorkspaceId,
      mobile: savedMobile,
      email: savedEmail,
      city: savedCity,
      businessName: savedBusinessName,
      roles: savedRoles,
      workspaceIds: savedWorkspaceIds,
    });
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-[var(--primary)]/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-person-title"
    >
      <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[22px] border border-[var(--border)] bg-[var(--surface)] shadow-[0_24px_60px_rgba(30,38,49,0.28)] sm:max-w-xl sm:rounded-[22px]">
        {/* Sticky Header */}
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-[12px] bg-[var(--primary)] text-[var(--primary-foreground)]">
              <UserPlus className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="add-person-title"
                className="text-base font-semibold text-[var(--foreground)]"
              >
                Add Contact
              </h2>
              <p className="text-xs text-[var(--muted-foreground)]">
                Central directory across your companies & Personal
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
          {/* Scrollable Body */}
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
            {error && (
              <div className="flex items-start gap-2 rounded-[12px] border border-[var(--payable-border)] bg-[var(--payable-bg)] px-3.5 py-2.5 text-xs text-[var(--payable-text)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Duplicate Detection Banner */}
            {duplicateMatches.length > 0 && (
              <div className="rounded-[14px] border border-[var(--receivable-border)] bg-[var(--receivable-bg)]/80 p-3 space-y-2">
                <p className="text-xs font-semibold text-[var(--receivable-text)]">
                  Matching contact found in your central directory
                </p>
                <div className="space-y-1.5">
                  {duplicateMatches.map((match) => {
                    const wsName =
                      workspaces.find((w) => w.id === match.workspaceId)?.name ??
                      "Workspace";
                    return (
                      <div
                        key={match.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-white/80 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--foreground)] truncate">
                            {match.fullName}
                          </p>
                          <p className="text-[11px] text-[var(--muted-foreground)]">
                            {match.mobile ?? "No mobile"} · {wsName}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleLinkExisting(match)}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)] px-3 py-1.5 text-[11px] font-semibold text-[var(--primary-foreground)] hover:opacity-90 cursor-pointer disabled:opacity-50"
                        >
                          <Link2 className="h-3 w-3" />
                          Link existing
                        </button>
                      </div>
                    );
                  })}
                </div>
                {exactMobileMatches.length > 0 && (
                  <label className="flex items-start gap-2 pt-1 text-[11px] font-medium text-[var(--receivable-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmDifferentPerson}
                      onChange={(e) => setConfirmDifferentPerson(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      I confirm this is a separate person with the same phone number (do not link existing).
                    </span>
                  </label>
                )}
              </div>
            )}

            {/* Section A: Contact Identity */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
                  1. Contact Identity
                </h3>
                <span className="text-[11px] text-[var(--muted-foreground)]">
                  Phone is optional
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    Full Name *
                  </label>
                  <SpeakToFillButton
                    compact
                    prompt="Speak contact full name"
                    onTranscript={(spoken) =>
                      setFullName((prev) => mergeSpokenText(prev, spoken))
                    }
                  />
                </div>
                <input
                  required
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Enter full name"
                  className={INPUT_CONTROL_CLASS}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    Mobile Number
                  </label>
                  <div className="flex gap-1.5">
                    <select
                      aria-label="Country code"
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      className={cn(SELECT_CONTROL_CLASS, "w-24 shrink-0")}
                    >
                      {COUNTRY_CODES.map((code) => (
                        <option key={code} value={code}>
                          {code}
                        </option>
                      ))}
                    </select>
                    <input
                      type="tel"
                      value={mobile}
                      onChange={(e) => setMobile(e.target.value)}
                      placeholder="Enter mobile number"
                      className={INPUT_CONTROL_CLASS}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    Alternate Phone
                  </label>
                  <input
                    type="tel"
                    value={alternatePhone}
                    onChange={(e) => setAlternatePhone(e.target.value)}
                    placeholder="Optional secondary number"
                    className={INPUT_CONTROL_CLASS}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    Email
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Enter email address"
                    className={INPUT_CONTROL_CLASS}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    City
                  </label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Enter city"
                    className={INPUT_CONTROL_CLASS}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Address
                </label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Street, area, or landmark (optional)"
                  className={INPUT_CONTROL_CLASS}
                />
              </div>
            </section>

            {/* Section B: Roles & Company / Personal Associations */}
            <section className="space-y-3 border-t border-[var(--border)] pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
                2. Companies & Roles
              </h3>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Associate With (Companies / Personal) *
                </label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {selectableWorkspaces.map((ws) => {
                    const checked = selectedWorkspaceIds.includes(ws.id);
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => toggleWorkspace(ws.id)}
                        className={cn(
                          "flex items-center justify-between rounded-[12px] border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer",
                          checked
                            ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--foreground)] hover:bg-[var(--surface)]",
                        )}
                      >
                        <span className="flex items-center gap-2 truncate">
                          {ws.kind === "personal" ? (
                            <Lock className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <Building2 className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="truncate">{ws.name}</span>
                        </span>
                        <span className="text-[10px] opacity-80">
                          {checked ? "Selected" : "Add"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[var(--foreground)]">
                    Roles (optional, select all that apply)
                  </label>
                  {roles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRoles([])}
                      className="text-[11px] font-medium text-[var(--muted-foreground)] hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {PERSON_ROLES.map((role) => {
                    const selected = roles.includes(role);
                    return (
                      <button
                        key={role}
                        type="button"
                        onClick={() => toggleRole(role)}
                        className={cn(
                          "rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer",
                          selected
                            ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                        )}
                      >
                        {ROLE_LABELS[role]}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Section C: Collapsible Advanced Details */}
            <section className="border-t border-[var(--border)] pt-3">
              <button
                type="button"
                onClick={() => setShowAdvanced((prev) => !prev)}
                className="flex w-full items-center justify-between rounded-[10px] px-1 py-1.5 text-xs font-semibold text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
              >
                <span>Advanced Details (Business, GSTIN, Notes & Tags)</span>
                {showAdvanced ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>

              {showAdvanced && (
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[var(--foreground)]">
                        Business / Legal Name
                      </label>
                      <input
                        type="text"
                        value={businessName}
                        onChange={(e) => setBusinessName(e.target.value)}
                        placeholder="Enter business or legal name"
                        className={INPUT_CONTROL_CLASS}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-[var(--foreground)]">
                        GSTIN
                      </label>
                      <input
                        type="text"
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                        maxLength={15}
                        placeholder="15-character GSTIN"
                        className={INPUT_CONTROL_CLASS}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--foreground)]">
                      Tags (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={tagsText}
                      onChange={(e) => setTagsText(e.target.value)}
                      placeholder="Enter comma-separated tags"
                      className={INPUT_CONTROL_CLASS}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--foreground)]">
                      Company-Specific Notes
                    </label>
                    <textarea
                      rows={2}
                      value={companyNotes}
                      onChange={(e) => setCompanyNotes(e.target.value)}
                      placeholder="Terms, credit days, or company-specific context"
                      className={TEXTAREA_CONTROL_CLASS}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[var(--foreground)]">
                      General Notes
                    </label>
                    <textarea
                      rows={2}
                      value={generalNotes}
                      onChange={(e) => setGeneralNotes(e.target.value)}
                      placeholder="General notes across all companies"
                      className={TEXTAREA_CONTROL_CLASS}
                    />
                  </div>
                </div>
              )}
            </section>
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
              {saving ? "Saving..." : "Save Contact"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
