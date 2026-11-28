import {
  fromPaise,
  toPaise,
} from "../finance/financial-rules.ts";

export type RecycleBinEntityType = "transaction" | "document_metadata";
export type RecycleBinModuleFilter =
  | "all"
  | "money_in"
  | "money_out"
  | "documents";
export type RecycleBinSortOrder = "newest" | "oldest";

export interface RecycleBinItem {
  id: string;
  entityType: RecycleBinEntityType;
  moduleKey: "money_in" | "money_out" | "documents";
  moduleLabel: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  title: string;
  subtitle: string | null;
  amount: number | null;
  currency: "INR" | null;
  category: string | null;
  deletedAt: string;
  deletedByUserId: string | null;
  deletedByName: string;
  canRestore: boolean;
  canPermanentlyDelete: boolean;
  deleteRestrictionReason: string | null;
}

export interface RecycleBinFilterResolution {
  ok: boolean;
  errorMessage?: string;
  targetWorkspaceIds: string[];
  moduleFilter: RecycleBinModuleFilter;
  sortOrder: RecycleBinSortOrder;
  safePage: number;
  safePageSize: number;
}

const VALID_MODULE_FILTERS = new Set<RecycleBinModuleFilter>([
  "all",
  "money_in",
  "money_out",
  "documents",
]);

/**
 * Enforces server-side workspace scope, module filter allowlist, and pagination bounds
 * for Recycle Bin queries so no client parameter can read across unauthorized workspaces.
 */
export function resolveRecycleBinFilters({
  scopedWorkspaceIds,
  selectedWorkspaceId = "all",
  moduleFilter = "all",
  sortOrder = "newest",
  page = 1,
  pageSize = 25,
}: {
  scopedWorkspaceIds: readonly string[];
  selectedWorkspaceId?: string;
  moduleFilter?: string;
  sortOrder?: string;
  page?: number;
  pageSize?: number;
}): RecycleBinFilterResolution {
  const safePageSize = Math.min(50, Math.max(10, Math.floor(pageSize)));
  const safePage = Math.max(1, Math.floor(page));

  let targetWorkspaceIds = [...scopedWorkspaceIds];
  if (selectedWorkspaceId && selectedWorkspaceId !== "all") {
    if (!scopedWorkspaceIds.includes(selectedWorkspaceId)) {
      return {
        ok: false,
        errorMessage: "Selected workspace is outside your authorized scope.",
        targetWorkspaceIds: [],
        moduleFilter: "all",
        sortOrder: "newest",
        safePage,
        safePageSize,
      };
    }
    targetWorkspaceIds = [selectedWorkspaceId];
  }

  const normalizedModule: RecycleBinModuleFilter = VALID_MODULE_FILTERS.has(
    moduleFilter as RecycleBinModuleFilter,
  )
    ? (moduleFilter as RecycleBinModuleFilter)
    : "all";

  const normalizedSort: RecycleBinSortOrder =
    sortOrder === "oldest" ? "oldest" : "newest";

  return {
    ok: true,
    targetWorkspaceIds,
    moduleFilter: normalizedModule,
    sortOrder: normalizedSort,
    safePage,
    safePageSize,
  };
}

/**
 * Pure relational guard checking whether a recycled record may be permanently purged
 * without breaking active references or losing linked payment proof files.
 */
export function evaluatePermanentDeleteEligibility({
  entityType,
  isWorkspaceOwner,
  isSoftDeleted,
  linkedDocumentsCount = 0,
  linkedUpiQrCount = 0,
}: {
  entityType: RecycleBinEntityType;
  isWorkspaceOwner: boolean;
  isSoftDeleted: boolean;
  linkedDocumentsCount?: number;
  linkedUpiQrCount?: number;
}): { allowed: boolean; reason: string | null } {
  if (!isWorkspaceOwner) {
    return {
      allowed: false,
      reason: "Only the workspace owner can permanently delete records.",
    };
  }
  if (!isSoftDeleted) {
    return {
      allowed: false,
      reason: "Move the record to the Recycle Bin before permanently deleting it.",
    };
  }
  if (entityType === "transaction" && linkedDocumentsCount > 0) {
    return {
      allowed: false,
      reason: `Cannot permanently delete while ${linkedDocumentsCount} linked payment proof attachment${linkedDocumentsCount === 1 ? "" : "s"} still exist. Permanently delete those attachment(s) first or restore the transaction.`,
    };
  }
  if (entityType === "document_metadata" && linkedUpiQrCount > 0) {
    return {
      allowed: false,
      reason:
        "Cannot permanently delete while this file is linked as a UPI QR image on a contact profile.",
    };
  }
  return { allowed: true, reason: null };
}

/**
 * Pure financial exclusion helper guaranteeing soft-deleted transactions
 * (`deletedAt != null`) never contribute to active Money In/Out totals.
 */
export function sumActiveTransactionsPaise(
  rows: readonly {
    direction: "in" | "out";
    amount: number;
    status: string;
    deletedAt?: string | null;
  }[],
): { totalIn: number; totalOut: number; net: number; activeCount: number } {
  let inPaise = 0;
  let outPaise = 0;
  let activeCount = 0;
  const settled = new Set(["recorded", "proof_attached", "reconciled"]);

  for (const row of rows) {
    if (row.deletedAt) continue;
    activeCount += 1;
    if (!settled.has(row.status)) continue;
    if (row.direction === "in") inPaise += toPaise(row.amount);
    else outPaise += toPaise(row.amount);
  }

  return {
    totalIn: fromPaise(inPaise),
    totalOut: fromPaise(outPaise),
    net: fromPaise(inPaise - outPaise),
    activeCount,
  };
}

export function filterAndSortRecycleBinItems({
  items,
  search = "",
  sortOrder = "newest",
}: {
  items: readonly RecycleBinItem[];
  search?: string;
  sortOrder?: RecycleBinSortOrder;
}): RecycleBinItem[] {
  const q = search.trim().toLowerCase();
  const filtered = q
    ? items.filter((item) =>
        [
          item.title,
          item.subtitle ?? "",
          item.category ?? "",
          item.moduleLabel,
          item.workspaceName,
          item.deletedByName,
          item.amount !== null ? String(item.amount) : "",
        ].some((val) => val.toLowerCase().includes(q)),
      )
    : [...items];

  filtered.sort((a, b) => {
    const cmp = a.deletedAt.localeCompare(b.deletedAt);
    return sortOrder === "oldest" ? cmp : -cmp;
  });

  return filtered;
}

