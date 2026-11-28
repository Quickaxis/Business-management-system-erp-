import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluatePermanentDeleteEligibility,
  filterAndSortRecycleBinItems,
  resolveRecycleBinFilters,
  sumActiveTransactionsPaise,
  type RecycleBinItem,
} from "./recycle-bin-utils.ts";
import {
  formatActionLabel,
  normalizeAuditRecord,
  resolveAuditActionKind,
  resolveAuditEntityHref,
} from "../audit/audit-log-utils.ts";

describe("Recycle Bin workspace authorization and filter rules", () => {
  const wsA = "11111111-1111-4111-8111-111111111111";
  const wsB = "22222222-2222-4222-8222-222222222222";
  const wsOther = "99999999-9999-4999-8999-999999999999";

  it("blocks cross-workspace Recycle Bin access when an unauthorized workspace ID is requested", () => {
    const res = resolveRecycleBinFilters({
      scopedWorkspaceIds: [wsA, wsB],
      selectedWorkspaceId: wsOther,
    });
    assert.equal(res.ok, false);
    assert.match(res.errorMessage ?? "", /outside your authorized scope/i);
  });

  it("normalizes module filters, sort order, and pageSize safely", () => {
    const res = resolveRecycleBinFilters({
      scopedWorkspaceIds: [wsA, wsB],
      selectedWorkspaceId: wsB,
      moduleFilter: "money_out",
      sortOrder: "oldest",
      page: 0,
      pageSize: 999,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.targetWorkspaceIds, [wsB]);
    assert.equal(res.moduleFilter, "money_out");
    assert.equal(res.sortOrder, "oldest");
    assert.equal(res.safePage, 1);
    assert.equal(res.safePageSize, 50);
  });
});

describe("Permanent deletion authorization and relational safety checks", () => {
  it("forbids permanent deletion by non-owner workspace members", () => {
    const res = evaluatePermanentDeleteEligibility({
      entityType: "transaction",
      isWorkspaceOwner: false,
      isSoftDeleted: true,
    });
    assert.equal(res.allowed, false);
    assert.match(res.reason ?? "", /workspace owner/i);
  });

  it("forbids bypassing Recycle Bin to permanently delete an active (non-recycled) record", () => {
    const res = evaluatePermanentDeleteEligibility({
      entityType: "transaction",
      isWorkspaceOwner: true,
      isSoftDeleted: false,
    });
    assert.equal(res.allowed, false);
    assert.match(res.reason ?? "", /Recycle Bin/i);
  });

  it("blocks permanent deletion when a transaction still has linked payment proof attachments", () => {
    const res = evaluatePermanentDeleteEligibility({
      entityType: "transaction",
      isWorkspaceOwner: true,
      isSoftDeleted: true,
      linkedDocumentsCount: 2,
    });
    assert.equal(res.allowed, false);
    assert.match(res.reason ?? "", /2 linked payment proof attachment/i);
  });

  it("blocks permanent deletion when a document is still linked as a UPI QR image", () => {
    const res = evaluatePermanentDeleteEligibility({
      entityType: "document_metadata",
      isWorkspaceOwner: true,
      isSoftDeleted: true,
      linkedUpiQrCount: 1,
    });
    assert.equal(res.allowed, false);
    assert.match(res.reason ?? "", /UPI QR/i);
  });

  it("permits permanent deletion only when owner, soft-deleted, and free of blocking relations", () => {
    assert.equal(
      evaluatePermanentDeleteEligibility({
        entityType: "transaction",
        isWorkspaceOwner: true,
        isSoftDeleted: true,
        linkedDocumentsCount: 0,
      }).allowed,
      true,
    );
  });
});

describe("Soft delete financial exclusion and restore impact", () => {
  it("excludes soft-deleted Money In and Money Out records from active totals and includes them again once restored", () => {
    const ledger = [
      { direction: "in" as const, amount: 10000, status: "recorded", deletedAt: null },
      { direction: "out" as const, amount: 2500, status: "recorded", deletedAt: "2026-11-28T04:00:00.000Z" },
      { direction: "out" as const, amount: 1500, status: "proof_attached", deletedAt: null },
      { direction: "in" as const, amount: 5000, status: "recorded", deletedAt: "2026-11-28T04:10:00.000Z" },
    ];

    const whileRecycled = sumActiveTransactionsPaise(ledger);
    assert.equal(whileRecycled.activeCount, 2);
    assert.equal(whileRecycled.totalIn, 10000);
    assert.equal(whileRecycled.totalOut, 1500);
    assert.equal(whileRecycled.net, 8500);

    // Simulate restoring the Money Out item (preserving original amount/direction/status, clearing deletedAt)
    ledger[1] = { ...ledger[1]!, deletedAt: null };
    const afterRestore = sumActiveTransactionsPaise(ledger);
    assert.equal(afterRestore.activeCount, 3);
    assert.equal(afterRestore.totalIn, 10000);
    assert.equal(afterRestore.totalOut, 4000);
    assert.equal(afterRestore.net, 6000);
  });

  it("filters and sorts Recycle Bin items by deleted timestamp and search query", () => {
    const items: RecycleBinItem[] = [
      {
        id: "tx-1",
        entityType: "transaction",
        moduleKey: "money_out",
        moduleLabel: "Money Out",
        workspaceId: "ws-1",
        workspaceName: "Alpha Builders",
        workspaceKind: "company",
        title: "Steel Purchase",
        subtitle: "Materials · Ramesh Steels",
        amount: 42000,
        currency: "INR",
        category: "Materials",
        deletedAt: "2026-11-27T10:00:00.000Z",
        deletedByUserId: "u-1",
        deletedByName: "Chitra",
        canRestore: true,
        canPermanentlyDelete: true,
        deleteRestrictionReason: null,
      },
      {
        id: "doc-1",
        entityType: "document_metadata",
        moduleKey: "documents",
        moduleLabel: "Document",
        workspaceId: "ws-1",
        workspaceName: "Alpha Builders",
        workspaceKind: "company",
        title: "Payment Proof: Cement",
        subtitle: "receipt.png",
        amount: null,
        currency: null,
        category: "payment_proofs",
        deletedAt: "2026-11-28T08:00:00.000Z",
        deletedByUserId: "u-1",
        deletedByName: "Chitra",
        canRestore: true,
        canPermanentlyDelete: true,
        deleteRestrictionReason: null,
      },
    ];

    const newestFirst = filterAndSortRecycleBinItems({
      items,
      sortOrder: "newest",
    });
    assert.equal(newestFirst[0]?.id, "doc-1");

    const oldestFirst = filterAndSortRecycleBinItems({
      items,
      sortOrder: "oldest",
    });
    assert.equal(oldestFirst[0]?.id, "tx-1");

    const searched = filterAndSortRecycleBinItems({
      items,
      search: "cement",
    });
    assert.equal(searched.length, 1);
    assert.equal(searched[0]?.id, "doc-1");
  });
});

describe("Audit log integration for soft delete, restore, and permanent delete", () => {
  it("classifies soft_deleted, restored, and permanent deleted events cleanly", () => {
    assert.equal(resolveAuditActionKind("transaction.soft_deleted"), "delete");
    assert.equal(resolveAuditActionKind("transaction.restored"), "restore");
    assert.equal(resolveAuditActionKind("document_metadata.soft_deleted"), "delete");
    assert.equal(resolveAuditActionKind("document_metadata.restored"), "restore");

    assert.equal(
      formatActionLabel("transaction.soft_deleted", "finance", { direction: "out" }),
      "Money Out Moved to Recycle Bin",
    );
    assert.equal(
      formatActionLabel("transaction.restored", "finance", { direction: "in" }),
      "Money In Restored",
    );
    assert.equal(
      formatActionLabel("transaction.deleted", "finance", {
        direction: "out",
        permanent: true,
      }),
      "Money Out Permanently Deleted",
    );

    const softNorm = normalizeAuditRecord({
      action: "transaction.soft_deleted",
      entityType: "transaction",
      entityId: "11111111-1111-4111-8111-111111111111",
      actorUserId: null,
      metadata: { purpose: "Sand", direction: "out" },
    });
    assert.equal(softNorm.href, null);

    assert.equal(
      resolveAuditEntityHref(
        "transaction",
        "11111111-1111-4111-8111-111111111111",
        "restore",
      ),
      "/money/11111111-1111-4111-8111-111111111111",
    );
  });
});

