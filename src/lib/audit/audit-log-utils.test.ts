import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractAuditChanges,
  formatActionLabel,
  normalizeAuditRecord,
  resolveAuditActionKind,
  resolveAuditEntityHref,
  resolveAuditModuleKey,
  resolveAuditQueryFilters,
  sanitizeAuditMetadata,
} from "./audit-log-utils.ts";

describe("audit module, action, and label normalization", () => {
  it("classifies Finance Money In vs Money Out, People, UPI, Projects, Workspace, and Documents", () => {
    assert.equal(resolveAuditModuleKey("transaction"), "finance");
    assert.equal(resolveAuditModuleKey("payment_obligations"), "finance");
    assert.equal(resolveAuditModuleKey("people"), "people");
    assert.equal(resolveAuditModuleKey("person_upi_accounts"), "upi");
    assert.equal(resolveAuditModuleKey("projects"), "projects");
    assert.equal(resolveAuditModuleKey("workspace"), "workspace");
    assert.equal(resolveAuditModuleKey("workspace_settings"), "workspace");
    assert.equal(resolveAuditModuleKey("document_metadata"), "documents");

    assert.equal(
      formatActionLabel("transaction.created", "finance", { direction: "in" }),
      "Money In Created",
    );
    assert.equal(
      formatActionLabel("transaction.deleted", "finance", { direction: "out" }),
      "Money Out Deleted",
    );
    assert.equal(
      formatActionLabel("person_upi_accounts.created", "upi", {}),
      "UPI Added",
    );
    assert.equal(
      formatActionLabel("workspace_settings.updated", "workspace", {}),
      "Workspace Settings Updated",
    );
  });

  it("detects create, update, delete, and restore action kinds cleanly", () => {
    assert.equal(resolveAuditActionKind("people.created"), "create");
    assert.equal(resolveAuditActionKind("transaction.updated"), "update");
    assert.equal(resolveAuditActionKind("projects.deleted"), "delete");
    assert.equal(resolveAuditActionKind("person_upi_accounts.restored"), "restore");
    assert.equal(
      resolveAuditActionKind("person_upi_accounts.updated", {
        changes: [{ field: "is_active", previous: false, next: true }],
      }),
      "restore",
    );
  });
});

describe("audit update diff extraction and deleted snapshot summaries", () => {
  it("extracts structured changes and legacy previous/new field pairs", () => {
    const structured = extractAuditChanges({
      changes: [
        {
          field: "category",
          label: "Category",
          previous: "General",
          next: "Contractor Payment",
        },
        {
          field: "payment_method",
          label: "Payment Method",
          previous: "cash",
          next: "bank_transfer",
        },
      ],
    });
    assert.equal(structured.length, 2);
    assert.deepEqual(structured[0], {
      field: "category",
      label: "Category",
      previous: "General",
      next: "Contractor Payment",
    });

    const legacy = extractAuditChanges({
      previous_amount: 1200,
      new_amount: 1500,
      previous_status: "pending",
      new_status: "recorded",
    });
    assert.equal(legacy.length, 2);
    assert.equal(legacy[0]?.previous, "1200");
    assert.equal(legacy[0]?.next, "1500");
  });

  it("preserves snapshot label on deleted records without linking to broken detail routes", () => {
    const deletedNorm = normalizeAuditRecord({
      action: "transaction.deleted",
      entityType: "transaction",
      entityId: "11111111-1111-1111-1111-111111111111",
      actorUserId: "22222222-2222-2222-2222-222222222222",
      currentUserId: "22222222-2222-2222-2222-222222222222",
      currentUserName: "Chitra Sharma",
      metadata: {
        direction: "out",
        amount: 25000,
        purpose: "Cement Advance",
        category: "Materials",
      },
    });

    assert.equal(deletedNorm.actorDisplayName, "Chitra Sharma");
    assert.equal(deletedNorm.actionKind, "delete");
    assert.equal(deletedNorm.entityName, "Cement Advance");
    assert.equal(deletedNorm.href, null);
    assert.match(deletedNorm.summary, /Money Out Deleted/);
    assert.match(deletedNorm.summary, /Cement Advance/);

    assert.equal(
      resolveAuditEntityHref(
        "transaction",
        "11111111-1111-1111-1111-111111111111",
        "create",
      ),
      "/money/11111111-1111-1111-1111-111111111111",
    );
  });
});

describe("sensitive data exclusion and redaction", () => {
  it("strips tokens, passwords, secrets, R2 object keys, and base64 image data URLs", () => {
    const sanitized = sanitizeAuditMetadata({
      purpose: "Office Internet",
      password: "super-secret-password",
      access_token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def",
      service_role_key: "sb_secret_123",
      r2_object_key: "workspaces/123/payment_proofs/secret.png",
      logoDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA",
      custom_bearer: "Bearer some-jwt-token",
    });

    assert.equal(sanitized.purpose, "Office Internet");
    assert.equal(sanitized.password, undefined);
    assert.equal(sanitized.access_token, undefined);
    assert.equal(sanitized.service_role_key, undefined);
    assert.equal(sanitized.r2_object_key, undefined);
    assert.equal(sanitized.logoDataUrl, "[Logo configured]");
    assert.equal(sanitized.custom_bearer, "[Redacted]");
  });

  it("drops sensitive keys even inside diff change arrays", () => {
    const diffs = extractAuditChanges({
      changes: [
        { field: "password", label: "Password", previous: "old", next: "new" },
        { field: "gstin", label: "GSTIN", previous: null, next: "29AABCA1234E1Z2" },
      ],
    });

    assert.equal(diffs.length, 1);
    assert.equal(diffs[0]?.field, "gstin");
  });
});

describe("audit query authorization, scoping, and pagination filters", () => {
  const wsA = "11111111-1111-4111-8111-111111111111";
  const wsB = "22222222-2222-4222-8222-222222222222";
  const wsUnauthorized = "33333333-3333-4333-8333-333333333333";
  const currentUser = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherUser = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("blocks forged workspace IDs outside user authorized scope", () => {
    const res = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA, wsB],
      selectedWorkspaceId: wsUnauthorized,
      currentUserId: currentUser,
      hasPrivilegedActorView: true,
    });
    assert.equal(res.ok, false);
    assert.match(res.errorMessage ?? "", /outside your authorized scope/i);
  });

  it("restricts filtering by another user unless caller holds owner or admin permissions", () => {
    const nonAdminRes = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA],
      actorUserId: otherUser,
      currentUserId: currentUser,
      hasPrivilegedActorView: false,
    });
    assert.equal(nonAdminRes.ok, false);
    assert.match(nonAdminRes.errorMessage ?? "", /owner or admin permissions/i);

    const selfRes = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA],
      actorUserId: currentUser,
      currentUserId: currentUser,
      hasPrivilegedActorView: false,
    });
    assert.equal(selfRes.ok, true);
    assert.equal(selfRes.actorUserId, currentUser);

    const adminRes = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA],
      actorUserId: otherUser,
      currentUserId: currentUser,
      hasPrivilegedActorView: true,
    });
    assert.equal(adminRes.ok, true);
    assert.equal(adminRes.actorUserId, otherUser);
  });

  it("rejects malformed actor UUIDs and clamps pageSize and filter mappings cleanly", () => {
    const badActor = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA],
      actorUserId: "not-a-uuid",
      currentUserId: currentUser,
      hasPrivilegedActorView: true,
    });
    assert.equal(badActor.ok, false);

    const valid = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA, wsB],
      selectedWorkspaceId: wsB,
      moduleFilter: "finance",
      actionKind: "update",
      fromDate: "2026-11-01",
      toDate: "2026-11-28",
      page: -3,
      pageSize: 500,
      currentUserId: currentUser,
      hasPrivilegedActorView: true,
    });
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.targetWorkspaceIds, [wsB]);
    assert.deepEqual(valid.entityTypes, [
      "transaction",
      "payment_obligations",
      "recurring_schedules",
      "budgets",
      "approval_requests",
      "approval_policies",
    ]);
    assert.equal(valid.actionLikePattern, "%.updated");
    assert.deepEqual(valid.actionPatterns, [
      "%.updated",
      "%.approved",
      "%.step_approved",
      "%.paused",
      "%.resumed",
      "%.completed",
      "%.cancelled",
    ]);
    assert.equal(valid.safePage, 1);

    const remFilter = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA],
      moduleFilter: "reminders",
      actionKind: "delete",
      currentUserId: currentUser,
      hasPrivilegedActorView: true,
    });
    assert.deepEqual(remFilter.entityTypes, ["reminders"]);
    assert.deepEqual(remFilter.actionPatterns, [
      "%.deleted",
      "%.soft_deleted",
      "%.rejected",
    ]);
    assert.equal(valid.safePageSize, 50);
    assert.equal(valid.fromIso, "2026-11-01T00:00:00.000Z");
    assert.equal(valid.toIso, "2026-11-28T23:59:59.999Z");

    const invalidAndReversed = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA],
      fromDate: "2026-11-28",
      toDate: "2026-11-20",
      currentUserId: currentUser,
      hasPrivilegedActorView: true,
    });
    assert.equal(invalidAndReversed.fromIso, "2026-11-20T00:00:00.000Z");
    assert.equal(invalidAndReversed.toIso, "2026-11-28T23:59:59.999Z");

    const badCalendar = resolveAuditQueryFilters({
      scopedWorkspaceIds: [wsA],
      fromDate: "2026-02-31",
      toDate: "not-a-date",
      currentUserId: currentUser,
      hasPrivilegedActorView: true,
    });
    assert.equal(badCalendar.fromIso, null);
    assert.equal(badCalendar.toIso, null);
  });
});
