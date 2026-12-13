"use client";

import * as React from "react";
import { Check, Phone, Search, UserPlus } from "lucide-react";
import { BizFlowBottomSheet } from "@/components/ui/bizflow-bottom-sheet";
import {
  sanitizePickedContactName,
  type ContactMatchPerson,
} from "@/lib/money/contact-matcher";

export interface SelectedPaytmContact {
  name: string;
  phone: string;
  matchedPersonId: string | null;
}

export interface PaytmContactSheetProps {
  open: boolean;
  onClose: () => void;
  direction: "in" | "out";
  people: ContactMatchPerson[];
  selectedPersonId: string;
  selectedContactName?: string;
  selectedContactPhone?: string;
  initialMode?: "list" | "add";
  onSelectContact: (contact: SelectedPaytmContact) => void;
  onConfirmNewPerson: (name: string, mobile: string) => void;
}

export function PaytmContactSheet(props: PaytmContactSheetProps) {
  if (!props.open) return null;
  return <PaytmContactSheetInner {...props} />;
}

function PaytmContactSheetInner({
  onClose,
  direction,
  people,
  selectedPersonId,
  selectedContactName,
  selectedContactPhone,
  initialMode = "list",
  onSelectContact,
  onConfirmNewPerson,
}: PaytmContactSheetProps) {
  const [search, setSearch] = React.useState("");
  const [showAddNew, setShowAddNew] = React.useState(initialMode === "add");
  const [draftName, setDraftName] = React.useState("");
  const [draftPhone, setDraftPhone] = React.useState("");

  const sortedPeople = React.useMemo(() => {
    return [...people]
      .map((p) => ({
        ...p,
        displayName:
          sanitizePickedContactName(p.fullName) ||
          (p.mobile ?? "").trim() ||
          "Unnamed Contact",
      }))
      .sort((a, b) =>
        a.displayName.localeCompare(b.displayName, undefined, {
          sensitivity: "base",
        }),
      );
  }, [people]);

  const filteredPeople = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    if (!q) return sortedPeople;
    return sortedPeople.filter((p) => {
      if (p.displayName.toLowerCase().includes(q)) return true;
      if ((p.mobile ?? "").toLowerCase().includes(q)) return true;
      if (qDigits.length >= 2) {
        const pDigits = (p.mobile ?? "").replace(/\D/g, "");
        if (pDigits.includes(qDigits)) return true;
      }
      return false;
    });
  }, [sortedPeople, search]);

  return (
    <BizFlowBottomSheet
      open
      onClose={onClose}
      title={
        showAddNew
          ? "Add New Person"
          : direction === "out"
            ? "Paid To"
            : "Received From"
      }
      subtitle={
        showAddNew
          ? "Create a new BizFlow contact for this payment"
          : "Select an existing contact or add a new person"
      }
      closeAriaLabel="Close contact selector"
      overlayId="paytm-contact-sheet"
      sheetDataAttr="data-paytm-contact-sheet"
      scrollContainerDataAttr="data-contact-sheet-scroll"
      maxHeightClassName="max-h-[84dvh]"
      scrollContainerClassName="px-4 pt-2 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]"
      fixedSubheader={
        !showAddNew ? (
          <div className="px-4 pt-3 pb-2 space-y-2">
            <div className="flex items-center gap-2 rounded-xl border border-[#e5ded2] bg-white px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-[#8a8275]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or phone number..."
                className="w-full bg-transparent text-xs text-[#191a17] placeholder:text-[#9c9487] focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                if (search.trim() && !draftName) {
                  const isPhoneLike = /^\+?[\d\s\-()]{5,}$/.test(search.trim());
                  if (isPhoneLike) setDraftPhone(search.trim());
                  else setDraftName(search.trim());
                }
                setShowAddNew(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#ddd6fe] bg-[#f3f0ff] px-3 py-1.5 text-xs font-semibold text-[#4f46e5] hover:bg-[#e9e3ff] cursor-pointer"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>Add New Person</span>
            </button>
          </div>
        ) : undefined
      }
    >
      {showAddNew ? (
        <div className="space-y-3 rounded-2xl border border-[#e5ded2] bg-white p-3.5">
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-[#191a17]">
              Full Name *
            </label>
            <input
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="e.g. Rahul Sharma"
              className="h-10 w-full rounded-xl border border-[#e5ded2] bg-[#faf7f2] px-3 text-xs text-[#191a17] focus:outline-none focus:ring-2 focus:ring-[#5b4ce6]/25"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-[#191a17]">
              Mobile Number (Optional)
            </label>
            <input
              type="tel"
              inputMode="tel"
              value={draftPhone}
              onChange={(e) => setDraftPhone(e.target.value)}
              placeholder="e.g. 9876543210"
              className="h-10 w-full rounded-xl border border-[#e5ded2] bg-[#faf7f2] px-3 text-xs text-[#191a17] focus:outline-none focus:ring-2 focus:ring-[#5b4ce6]/25"
            />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                if (initialMode === "add") {
                  onClose();
                } else {
                  setShowAddNew(false);
                }
              }}
              className="flex-1 rounded-xl border border-[#e5ded2] bg-white px-3 py-2.5 text-xs font-semibold text-[#5c574d] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!draftName.trim()}
              onClick={() => {
                onConfirmNewPerson(draftName.trim(), draftPhone.trim());
                onClose();
              }}
              className="flex-1 rounded-xl bg-[#5b4ce6] px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
            >
              Save &amp; Select
            </button>
          </div>
        </div>
      ) : filteredPeople.length === 0 ? (
        <div className="py-8 text-center space-y-2">
          <p className="text-xs text-[#7c7569]">
            {search.trim()
              ? `No contacts matching "${search.trim()}".`
              : "No BizFlow contacts yet."}
          </p>
          <button
            type="button"
            onClick={() => {
              if (search.trim()) {
                const isPhoneLike = /^\+?[\d\s\-()]{5,}$/.test(search.trim());
                if (isPhoneLike) setDraftPhone(search.trim());
                else setDraftName(search.trim());
              }
              setShowAddNew(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#5b4ce6] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
          >
            <UserPlus className="h-3.5 w-3.5" />
            Add New Person
          </button>
        </div>
      ) : (
        <div className="space-y-1.5">
          {filteredPeople.map((p) => {
            const isSelected =
              p.id === selectedPersonId ||
              (!selectedPersonId &&
                Boolean(selectedContactPhone) &&
                p.mobile === selectedContactPhone) ||
              (!selectedPersonId &&
                !selectedContactPhone &&
                Boolean(selectedContactName) &&
                p.displayName === selectedContactName);
            const initial = (p.displayName[0] ?? "?").toUpperCase();

            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  onSelectContact({
                    name: p.displayName,
                    phone: (p.mobile ?? "").trim(),
                    matchedPersonId: p.id,
                  });
                  onClose();
                }}
                className={`flex w-full items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                  isSelected
                    ? "border-[#5b4ce6] bg-[#f1efff]"
                    : "border-[#e8e1d5] bg-white hover:bg-[#f5f0e8]"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#f1efff] text-xs font-bold text-[#5b4ce6]">
                    {initial}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-[#191a17]">
                      {p.displayName}
                    </span>
                    <span className="flex items-center gap-1 text-[11px] text-[#7c7569]">
                      <Phone className="h-3 w-3 shrink-0" />
                      <span className="truncate">
                        {p.mobile?.trim() || "No phone number"}
                      </span>
                    </span>
                  </span>
                </span>
                {isSelected && (
                  <Check className="h-4 w-4 shrink-0 text-[#5b4ce6]" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </BizFlowBottomSheet>
  );
}
