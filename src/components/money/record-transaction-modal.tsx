"use client";

import { useEffect } from "react";
import { NewPaymentForm } from "@/components/money/new-payment-form";
import type {
  ObligationRecord,
  TransactionRecord,
  Workspace,
  WorkspaceCustomCategory,
} from "@/types/workspace";

interface RecordTransactionModalProps {
  open: boolean;
  onClose: () => void;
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
  properties?: { id: string; workspaceId: string; name: string }[];
  obligations?: ObligationRecord[];
  customCategoriesByWorkspace?: Record<string, WorkspaceCustomCategory[]>;
  onCategoryCreated?: (cat: WorkspaceCustomCategory) => void;
  onSaved?: (tx: TransactionRecord) => void;
}

export function RecordTransactionModal({
  open,
  onClose,
  initialDirection,
  prefillObligation,
  workspaces,
  activeWorkspace,
  r2Configured,
  people,
  projects,
  onSaved,
}: RecordTransactionModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="New Payment"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="relative w-full max-w-lg max-h-[94dvh] sm:max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#faf7f2] border border-[#e6dfd3] shadow-2xl">
        <NewPaymentForm
          initialDirection={initialDirection}
          prefillObligation={prefillObligation}
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
          r2Configured={r2Configured}
          people={people}
          projects={projects}
          onClose={onClose}
          onSaved={onSaved}
          showHeader={true}
        />
      </div>
    </div>
  );
}
