import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  AmbiguousTransferError,
  evaluateUserDeletionEligibility,
  executePermanentUserDeletion,
  executeTransferWithRecovery,
  loadUserDeletionTargetState,
  ManualRecoveryRequiredError,
  type TargetStateQueryAdapter,
  type UserDeletionAuditEntry,
  type UserDeletionDeps,
  type UserDeletionMembershipRow,
  type UserDeletionTargetState,
  type WorkspaceTransferSnapshot,
} from "./user-deletion.ts";

const ACTOR_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_ID = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_ID = "33333333-3333-4333-8333-333333333333";
const WORKSPACE_ID_2 = "44444444-4444-4444-8444-444444444444";
const WORKSPACE_ID_3 = "55555555-5555-4555-8555-555555555555";

function makeTargetState(
  overrides: Partial<UserDeletionTargetState> = {},
): UserDeletionTargetState {
  return {
    exists: true,
    userId: TARGET_ID,
    email: "member@example.com",
    fullName: "Test Member",
    accountStatus: "active",
    isPlatformAdmin: false,
    ownedWorkspaces: [],
    lastOwnerWorkspaces: [],
    approvalRequestCount: 0,
    approvalDecisionCount: 0,
    memberships: [
      {
        id: "mem-1",
        workspace_id: WORKSPACE_ID,
        user_id: TARGET_ID,
        role: "member",
        status: "active",
      },
    ],
    ...overrides,
  };
}

function makeQueryAdapter(
  overrides: Partial<TargetStateQueryAdapter> = {},
): TargetStateQueryAdapter {
  return {
    getAuthUser: async (id) => ({
      user: {
        id,
        email: "member@example.com",
        user_metadata: { full_name: "Test Member" },
      },
      error: null,
    }),
    getProfile: async () => ({
      data: { full_name: "Test Member", account_status: "active" },
      error: null,
    }),
    getPlatformAdmin: async () => ({
      data: null,
      error: null,
    }),
    getOwnedWorkspaces: async () => ({
      data: [],
      error: null,
    }),
    getWorkspaceMemberships: async () => ({
      data: [
        {
          id: "mem-1",
          workspace_id: WORKSPACE_ID,
          user_id: TARGET_ID,
          role: "owner",
          status: "active",
        },
      ],
      error: null,
    }),
    getApprovalRequestCount: async () => ({
      count: 0,
      error: null,
    }),
    getApprovalDecisionCount: async () => ({
      count: 0,
      error: null,
    }),
    getOtherActiveOwnerCount: async () => ({
      count: 1,
      error: null,
    }),
    getWorkspaceName: async () => ({
      data: { name: "Acme ERP" },
      error: null,
    }),
    ...overrides,
  };
}

function makeHarness(
  targetOverrides: Partial<UserDeletionTargetState> = {},
  depOverrides: Partial<UserDeletionDeps> = {},
) {
  const calls: string[] = [];
  const audits: UserDeletionAuditEntry[] = [];
  const diagnostics: Array<{ message: string; details: Record<string, unknown> }> = [];
  let membershipsRestored: UserDeletionMembershipRow[] = [];
  let rolledBackTransfers: WorkspaceTransferSnapshot[] = [];

  const targetState = makeTargetState(targetOverrides);

  const deps: UserDeletionDeps = {
    requireSuperAdmin: async () => ({
      ok: true,
      actorUserId: ACTOR_ID,
      actorName: "Root Admin",
    }),
    loadTargetUserState: async () => targetState,
    recordAudit: async (entry) => {
      calls.push(`audit:${entry.action}`);
      audits.push(entry);
    },
    transferWorkspaceOwnership: async ({
      workspaceId,
      workspaceName,
      fromUserId,
    }) => {
      calls.push(`transfer:${workspaceId}`);
      return {
        workspaceId,
        workspaceName,
        previousOwnerUserId: fromUserId,
        previousActorMembership: null,
      };
    },
    verifyWorkspaceOwnershipTransfer: async ({ workspaceId }) => {
      calls.push(`verifyTransfer:${workspaceId}`);
      return true;
    },
    rollbackWorkspaceTransfers: async (snapshots) => {
      calls.push(`rollbackTransfers:${snapshots.length}`);
      rolledBackTransfers = snapshots;
      return {
        rolledBackWorkspaceIds: snapshots
          .filter((s) => !s.alreadyTransferred)
          .map((s) => s.workspaceId),
        failed: [],
      };
    },
    removeWorkspaceMemberships: async () => {
      calls.push("removeMemberships");
    },
    restoreWorkspaceMemberships: async (rows) => {
      calls.push("restoreMemberships");
      membershipsRestored = rows;
    },
    deleteAuthUser: async () => {
      calls.push("deleteAuthUser");
      return { ok: true };
    },
    verifyAuthUserAbsent: async () => false,
    cleanupOrphanedProfileIfPresent: async () => {
      calls.push("cleanupProfile");
    },
    logDiagnostic: (message, details) => {
      diagnostics.push({ message, details });
    },
    ...depOverrides,
  };

  return {
    deps,
    calls,
    audits,
    diagnostics,
    getMembershipsRestored: () => membershipsRestored,
    getRolledBackTransfers: () => rolledBackTransfers,
  };
}

test("1. blocks unauthorized / non-super-admin caller", async () => {
  const { deps, calls } = makeHarness(
    {},
    {
      requireSuperAdmin: async () => ({
        ok: false,
        error: "Platform Super Admin privileges required.",
      }),
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "User requested permanent erasure",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Super Admin/i);
  assert.deepEqual(calls, []);
});

test("2. blocks self-deletion", async () => {
  const { deps, calls } = makeHarness({ userId: ACTOR_ID });

  const res = await executePermanentUserDeletion(
    {
      userId: ACTOR_ID,
      confirmEmail: "member@example.com",
      reason: "Attempt self delete",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Self-deletion/i);
  assert.deepEqual(calls, []);
});

test("3. blocks deletion of protected Platform Super Admin", async () => {
  const { deps, calls } = makeHarness({ isPlatformAdmin: true });

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding admin",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Super Admin/i);
  assert.deepEqual(calls, []);
});

test("4. automatically transfers multiple owned workspaces (deduplicated) and deletes user", async () => {
  const { deps, calls, audits, getRolledBackTransfers } = makeHarness({
    ownedWorkspaces: [
      { workspaceId: WORKSPACE_ID, workspaceName: "Acme ERP" },
      { workspaceId: WORKSPACE_ID_2, workspaceName: "Beta Ops" },
    ],
    lastOwnerWorkspaces: [
      { workspaceId: WORKSPACE_ID, workspaceName: "Acme ERP" },
    ],
  });

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding multi-workspace owner",
    },
    deps,
  );

  assert.equal(res.status, "success");
  assert.equal(res.data?.transferredWorkspaceCount, 2);
  assert.match(res.message, /2 workspaces transferred/i);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    `transfer:${WORKSPACE_ID_2}`,
    `verifyTransfer:${WORKSPACE_ID_2}`,
    "removeMemberships",
    "deleteAuthUser",
    "cleanupProfile",
    "audit:user_permanent_delete_completed",
  ]);
  assert.equal(getRolledBackTransfers().length, 0);
  assert.equal(audits[1].metadata.transferredWorkspaceCount, 2);
});

test("5. rolls back partial workspace transfers if a subsequent transfer fails and never calls Auth delete", async () => {
  const { deps, calls, audits, getRolledBackTransfers } = makeHarness(
    {
      ownedWorkspaces: [
        { workspaceId: WORKSPACE_ID, workspaceName: "Acme ERP" },
        { workspaceId: WORKSPACE_ID_2, workspaceName: "Beta Ops" },
      ],
    },
    {
      transferWorkspaceOwnership: async ({ workspaceId, workspaceName, fromUserId }) => {
        if (workspaceId === WORKSPACE_ID_2) {
          calls.push(`transfer:fail:${workspaceId}`);
          throw new Error("DB write failed on Beta Ops");
        }
        calls.push(`transfer:${workspaceId}`);
        return {
          workspaceId,
          workspaceName,
          previousOwnerUserId: fromUserId,
          previousActorMembership: null,
        };
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding owner",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /DB write failed on Beta Ops/);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    `transfer:fail:${WORKSPACE_ID_2}`,
    "rollbackTransfers:1",
    "audit:user_permanent_delete_failed",
  ]);
  assert.equal(getRolledBackTransfers().length, 1);
  assert.equal(audits[1].metadata.transfersRolledBack, 1);
});

test("5b. rolls back transfers if transfer verification fails before Auth delete", async () => {
  const { deps, calls, getRolledBackTransfers } = makeHarness(
    {
      ownedWorkspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Acme ERP" }],
    },
    {
      verifyWorkspaceOwnershipTransfer: async ({ workspaceId }) => {
        calls.push(`verifyTransfer:false:${workspaceId}`);
        return false;
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding owner",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Ownership transfer verification failed/);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:false:${WORKSPACE_ID}`,
    "rollbackTransfers:1",
    "audit:user_permanent_delete_failed",
  ]);
  assert.equal(getRolledBackTransfers().length, 1);
});

test("5c. rolls back both memberships and transfers if Auth delete fails", async () => {
  const { deps, calls, getMembershipsRestored, getRolledBackTransfers } =
    makeHarness(
      {
        ownedWorkspaces: [
          { workspaceId: WORKSPACE_ID, workspaceName: "Acme ERP" },
        ],
      },
      {
        deleteAuthUser: async () => {
          calls.push("deleteAuthUser:fail");
          return { ok: false, error: "Auth service unavailable" };
        },
      },
    );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding owner",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.equal(getMembershipsRestored().length, 1);
  assert.equal(getRolledBackTransfers().length, 1);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    "removeMemberships",
    "deleteAuthUser:fail",
    "restoreMemberships",
    "rollbackTransfers:1",
    "audit:user_permanent_delete_failed",
  ]);
});

test("6. blocks deletion when user has retained approval_requests or approval_decisions", async () => {
  const { deps, calls } = makeHarness({
    approvalRequestCount: 2,
    approvalDecisionCount: 1,
  });

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding approver",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /approval requests or decisions/i);
  assert.deepEqual(calls, []);
});

test("7. rejects mismatched confirmation email", async () => {
  const { deps, calls } = makeHarness();

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "wrong@example.com",
      reason: "Valid deletion reason",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Confirmation email does not match/i);
  assert.deepEqual(calls, []);
});

test("8. rejects missing or short deletion reason", async () => {
  const { deps, calls } = makeHarness();

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "no",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /at least 5 characters/i);
  assert.deepEqual(calls, []);
});

test("9. handles missing or already-deleted user cleanly", async () => {
  const { deps, calls } = makeHarness({ exists: false });

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Duplicate deletion click",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /not found or has already been deleted/i);
  assert.deepEqual(calls, []);
});

test("10. permanently deletes eligible user, records pre/post audit logs, and cleans up memberships", async () => {
  const { deps, calls, audits } = makeHarness();

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "User offboarded and requested erasure",
    },
    deps,
  );

  assert.equal(res.status, "success");
  assert.equal(res.data?.userId, TARGET_ID);
  assert.equal(res.data?.email, "member@example.com");
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "removeMemberships",
    "deleteAuthUser",
    "cleanupProfile",
    "audit:user_permanent_delete_completed",
  ]);
  assert.equal(audits[0].reason, "User offboarded and requested erasure");
  assert.equal(audits[1].metadata.removedMembershipCount, 1);
});

test("11. restores memberships and records failure audit when Auth delete fails (pre-Auth failure)", async () => {
  const { deps, calls, audits, getMembershipsRestored } = makeHarness(
    {},
    {
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:fail");
        return { ok: false, error: "Supabase Auth unavailable" };
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding user",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Supabase Auth unavailable/);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "removeMemberships",
    "deleteAuthUser:fail",
    "restoreMemberships",
    "audit:user_permanent_delete_failed",
  ]);
  assert.equal(getMembershipsRestored().length, 1);
  assert.equal(audits[1].metadata.membershipsRestored, true);
});

test("12. prevents concurrent duplicate deletion requests for the same user", async () => {
  let releaseFirst!: () => void;
  const firstHold = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const { deps } = makeHarness(
    {},
    {
      loadTargetUserState: async () => {
        await firstHold;
        return makeTargetState();
      },
    },
  );

  const p1 = executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "First delete request",
    },
    deps,
  );

  await Promise.resolve();

  const res2 = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Duplicate concurrent request",
    },
    deps,
  );

  assert.equal(res2.status, "error");
  assert.match(res2.message, /already in progress/i);

  releaseFirst();
  const res1 = await p1;
  assert.equal(res1.status, "success");
});

test("13. matches confirmation email case-insensitively with whitespace trimmed", () => {
  const result = evaluateUserDeletionEligibility({
    actorUserId: ACTOR_ID,
    target: makeTargetState({ email: "User.Name@Example.COM" }),
    confirmEmail: "  user.name@example.com ",
    reason: "Confirmed offboarding",
  });

  assert.equal(result.allowed, true);
});

const failingQueryCases: Array<{
  name: string;
  override: Partial<TargetStateQueryAdapter>;
}> = [
  {
    name: "getAuthUser (non-404 error)",
    override: {
      getAuthUser: async () => ({
        user: null,
        error: { message: "Auth gateway timeout", status: 504 },
      }),
    },
  },
  {
    name: "getProfile",
    override: {
      getProfile: async () => ({
        data: null,
        error: { message: "profiles read failed" },
      }),
    },
  },
  {
    name: "getPlatformAdmin",
    override: {
      getPlatformAdmin: async () => ({
        data: null,
        error: { message: "platform_admins read failed" },
      }),
    },
  },
  {
    name: "getOwnedWorkspaces",
    override: {
      getOwnedWorkspaces: async () => ({
        data: null,
        error: { message: "workspaces read failed" },
      }),
    },
  },
  {
    name: "getWorkspaceMemberships",
    override: {
      getWorkspaceMemberships: async () => ({
        data: null,
        error: { message: "workspace_members read failed" },
      }),
    },
  },
  {
    name: "getApprovalRequestCount",
    override: {
      getApprovalRequestCount: async () => ({
        count: null,
        error: { message: "approval_requests count failed" },
      }),
    },
  },
  {
    name: "getApprovalDecisionCount",
    override: {
      getApprovalDecisionCount: async () => ({
        count: null,
        error: { message: "approval_decisions count failed" },
      }),
    },
  },
  {
    name: "getOtherActiveOwnerCount",
    override: {
      getOtherActiveOwnerCount: async () => ({
        count: null,
        error: { message: "owner count query failed" },
      }),
    },
  },
  {
    name: "getWorkspaceName",
    override: {
      getWorkspaceName: async () => ({
        data: null,
        error: { message: "workspace name query failed" },
      }),
    },
  },
];

for (const tc of failingQueryCases) {
  test(`14. fail-closed ELIGIBILITY_CHECK_FAILED when ${tc.name} errors`, async () => {
    const adapter = makeQueryAdapter(tc.override);
    const { deps, calls } = makeHarness(
      {},
      {
        loadTargetUserState: (id) => loadUserDeletionTargetState(id, adapter),
      },
    );

    const res = await executePermanentUserDeletion(
      {
        userId: TARGET_ID,
        confirmEmail: "member@example.com",
        reason: "Offboarding user",
      },
      deps,
    );

    assert.equal(res.status, "error");
    assert.equal(res.code, "ELIGIBILITY_CHECK_FAILED");
    assert.match(res.message, /ELIGIBILITY_CHECK_FAILED/);
    assert.deepEqual(calls, []);
  });
}

test("15. profile cleanup error after successful Auth deletion is non-fatal and never restores memberships", async () => {
  const { deps, calls, audits } = makeHarness(
    {},
    {
      cleanupOrphanedProfileIfPresent: async () => {
        calls.push("cleanupProfile:throw");
        throw new Error("profiles row locked");
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding user",
    },
    deps,
  );

  assert.equal(res.status, "success");
  assert.equal(res.data?.cleanupWarning, "profiles row locked");
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "removeMemberships",
    "deleteAuthUser",
    "cleanupProfile:throw",
    "audit:user_permanent_delete_completed",
  ]);
  assert.equal(
    audits[1].metadata.profileCleanupWarning,
    "profiles row locked",
  );
});

test("16. completion audit failure after successful Auth deletion never restores memberships or reports Auth failure", async () => {
  const { deps, calls, diagnostics } = makeHarness(
    {},
    {
      recordAudit: async (entry) => {
        if (entry.action === "user_permanent_delete_completed") {
          calls.push("audit:completed:throw");
          throw new Error("audit_logs write timeout");
        }
        calls.push(`audit:${entry.action}`);
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding user",
    },
    deps,
  );

  assert.equal(res.status, "success");
  assert.equal(res.data?.auditWarning, true);
  assert.match(res.message, /completion audit logging failed/i);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "removeMemberships",
    "deleteAuthUser",
    "cleanupProfile",
    "audit:completed:throw",
  ]);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].details.targetUserId, TARGET_ID);
  assert.equal("targetEmail" in diagnostics[0].details, false);
});

test("17. idempotent terminal handling when Auth returns user_not_found and absence is verified", async () => {
  const { deps, calls, audits } = makeHarness(
    {},
    {
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:notFound");
        return { ok: false, error: "User not found", notFound: true };
      },
      verifyAuthUserAbsent: async () => {
        calls.push("verifyAuthUserAbsent:true");
        return true;
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Concurrent deletion cleanup",
    },
    deps,
  );

  assert.equal(res.status, "success");
  assert.equal(res.data?.alreadyDeleted, true);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "removeMemberships",
    "deleteAuthUser:notFound",
    "verifyAuthUserAbsent:true",
    "cleanupProfile",
    "audit:user_permanent_delete_completed",
  ]);
  assert.equal(audits[1].metadata.idempotentAlreadyDeleted, true);
});

test("18. restores memberships if Auth reports not-found but verification shows user still exists", async () => {
  const { deps, calls, getMembershipsRestored } = makeHarness(
    {},
    {
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:notFound");
        return { ok: false, error: "User not found", notFound: true };
      },
      verifyAuthUserAbsent: async () => {
        calls.push("verifyAuthUserAbsent:false");
        return false;
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Offboarding user",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.equal(getMembershipsRestored().length, 1);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "removeMemberships",
    "deleteAuthUser:notFound",
    "verifyAuthUserAbsent:false",
    "restoreMemberships",
    "audit:user_permanent_delete_failed",
  ]);
});

test("19. verifies ownership transfer RPC migration and server action integration", () => {
  const migrationSql = fs.readFileSync(
    path.resolve(
      "supabase/migrations/20261205000001_platform_workspace_ownership_transfer_rpc.sql",
    ),
    "utf8",
  );
  assert.match(migrationSql, /private\.is_platform_super_admin\(\)/);
  assert.match(migrationSql, /app\.platform_ownership_transfer/);
  assert.match(
    migrationSql,
    /allow_platform_transfer boolean :=[\s\S]*app\.platform_ownership_transfer[\s\S]*and private\.is_platform_super_admin\(\)/,
  );
  assert.match(migrationSql, /workspace\.ownership_transferred/);
  assert.match(migrationSql, /workspace\.ownership_transfer_rolled_back/);
  assert.match(
    migrationSql,
    /revoke all on function public\.platform_transfer_workspace_ownership[\s\S]*from public, anon/i,
  );
  assert.match(
    migrationSql,
    /Workspace ownership cannot be modified through standard updates/,
  );
  assert.match(migrationSql, /business_os\.platform_admin_op/);
  assert.match(migrationSql, /'workspace\.updated'/);
  assert.match(migrationSql, /previous_business_type/);
  assert.match(migrationSql, /coalesce\(auth\.uid\(\), new\.owner_user_id\)/);
  assert.doesNotMatch(
    migrationSql,
    /public\.workspace_members[^;]*updated_at/i,
  );

  const actionsSrc = fs.readFileSync(
    path.resolve("src/lib/actions/super-admin-actions.ts"),
    "utf8",
  );
  assert.match(actionsSrc, /platform_transfer_workspace_ownership/);
  assert.match(actionsSrc, /platform_rollback_workspace_ownership/);
});

test("20. blocks unauthorised RPC ownership transfer without touching memberships or Auth", async () => {
  const { deps, calls } = makeHarness(
    {
      ownedWorkspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Personal" }],
    },
    {
      transferWorkspaceOwnership: async ({ workspaceName }) => {
        calls.push("transfer:unauthorised");
        throw new Error(
          `Failed to transfer ownership of ${workspaceName}: Platform Super Admin privileges required`,
        );
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Attempted transfer",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Platform Super Admin privileges required/);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "transfer:unauthorised",
    "audit:user_permanent_delete_failed",
  ]);
});

test("21. blocks RPC transfer when workspace is owned by a different user (wrong current owner)", async () => {
  const { deps, calls } = makeHarness(
    {
      ownedWorkspaces: [
        { workspaceId: WORKSPACE_ID, workspaceName: "Tora developers" },
      ],
    },
    {
      transferWorkspaceOwnership: async ({ workspaceName }) => {
        calls.push("transfer:wrongOwner");
        throw new Error(
          `Failed to transfer ownership of ${workspaceName}: Workspace ownership mismatch: target user is not the current owner`,
        );
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Wrong owner transfer check",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /target user is not the current owner/i);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "transfer:wrongOwner",
    "audit:user_permanent_delete_failed",
  ]);
});

test("22. handles duplicate/already-transferred workspace idempotently and rolls back only newly transferred workspaces on partial failure", async () => {
  const { deps, calls, audits, getRolledBackTransfers } = makeHarness(
    {
      ownedWorkspaces: [
        { workspaceId: WORKSPACE_ID, workspaceName: "Personal" },
        { workspaceId: WORKSPACE_ID_2, workspaceName: "Tora developers" },
      ],
    },
    {
      transferWorkspaceOwnership: async ({ workspaceId, workspaceName, fromUserId }) => {
        if (workspaceId === WORKSPACE_ID) {
          calls.push(`transfer:already:${workspaceId}`);
          return {
            workspaceId,
            workspaceName,
            previousOwnerUserId: null,
            alreadyTransferred: true,
            previousActorMembership: { role: "owner", status: "active" },
          };
        }
        calls.push(`transfer:${workspaceId}`);
        return {
          workspaceId,
          workspaceName,
          previousOwnerUserId: fromUserId,
          previousType: "company",
          alreadyTransferred: false,
          previousActorMembership: null,
        };
      },
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:fail");
        return { ok: false, error: "Auth outage" };
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Partial rollback check",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.equal(getRolledBackTransfers().length, 2);
  assert.equal(getRolledBackTransfers()[0].alreadyTransferred, true);
  assert.equal(getRolledBackTransfers()[1].alreadyTransferred, false);
  assert.equal(audits[1].metadata.transfersRolledBack, 1);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:already:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    `transfer:${WORKSPACE_ID_2}`,
    `verifyTransfer:${WORKSPACE_ID_2}`,
    "removeMemberships",
    "deleteAuthUser:fail",
    "restoreMemberships",
    "rollbackTransfers:2",
    "audit:user_permanent_delete_failed",
  ]);
});

test("23. reports manualRecoveryRequired when rollbackWorkspaceTransfers fails while still restoring memberships", async () => {
  const { deps, calls, audits, getMembershipsRestored } = makeHarness(
    {
      ownedWorkspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Personal" }],
    },
    {
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:fail");
        return { ok: false, error: "Auth unavailable" };
      },
      rollbackWorkspaceTransfers: async () => {
        calls.push("rollbackTransfers:throw");
        throw new Error("Failed to roll back ownership of Personal: RPC timeout");
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Rollback failure test",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.equal(res.code, "MANUAL_RECOVERY_REQUIRED");
  assert.match(res.message, /Manual recovery is required/i);
  assert.match(res.message, /Failed to roll back ownership of Personal/);
  assert.equal(getMembershipsRestored().length, 1);
  assert.equal(audits[1].metadata.membershipsRestored, true);
  assert.equal(audits[1].metadata.transfersRolledBack, 0);
  assert.equal(audits[1].metadata.manualRecoveryRequired, true);
  assert.deepEqual(audits[1].metadata.compensationErrors, [
    "Failed to roll back ownership of Personal: RPC timeout",
  ]);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    "removeMemberships",
    "deleteAuthUser:fail",
    "restoreMemberships",
    "rollbackTransfers:throw",
    "audit:user_permanent_delete_failed",
  ]);
});

test("24. reports manualRecoveryRequired when restoreWorkspaceMemberships fails while still rolling back transfers", async () => {
  const { deps, calls, audits, getRolledBackTransfers } = makeHarness(
    {
      ownedWorkspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Personal" }],
    },
    {
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:fail");
        return { ok: false, error: "Auth unavailable" };
      },
      restoreWorkspaceMemberships: async () => {
        calls.push("restoreMemberships:throw");
        throw new Error("Failed to restore workspace memberships: constraint violation");
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Membership restore failure test",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.equal(res.code, "MANUAL_RECOVERY_REQUIRED");
  assert.match(res.message, /Manual recovery is required/i);
  assert.match(res.message, /Failed to restore workspace memberships/);
  assert.equal(getRolledBackTransfers().length, 1);
  assert.equal(audits[1].metadata.membershipsRestored, false);
  assert.equal(audits[1].metadata.transfersRolledBack, 1);
  assert.equal(audits[1].metadata.manualRecoveryRequired, true);
  assert.deepEqual(audits[1].metadata.compensationErrors, [
    "Failed to restore workspace memberships: constraint violation",
  ]);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    "removeMemberships",
    "deleteAuthUser:fail",
    "restoreMemberships:throw",
    "rollbackTransfers:1",
    "audit:user_permanent_delete_failed",
  ]);
});

test("25. verifies already-transferred branch refuses silent membership mutation and rollback checks RPC status & restore errors", () => {
  const migrationSql = fs.readFileSync(
    path.resolve(
      "supabase/migrations/20261205000001_platform_workspace_ownership_transfer_rpc.sql",
    ),
    "utf8",
  );
  const alreadyBranch = migrationSql.match(
    /if v_ws\.owner_user_id = p_to_user_id then[\s\S]*?return jsonb_build_object\([\s\S]*?\);/,
  );
  assert.ok(alreadyBranch, "already-transferred branch must exist");
  assert.match(
    alreadyBranch[0],
    /without an active owner membership; manual membership repair required/,
  );
  assert.doesNotMatch(alreadyBranch[0], /\binsert into\b|\bupdate\b/i);

  const actionsSrc = fs.readFileSync(
    path.resolve("src/lib/actions/super-admin-actions.ts"),
    "utf8",
  );
  assert.match(actionsSrc, /status !== "rolled_back"/);
  assert.match(actionsSrc, /Failed to restore workspace memberships/);
});

test("26. logs sanitized diagnostic and reports audit warning when user_permanent_delete_failed audit write fails", async () => {
  const { deps, calls, diagnostics } = makeHarness(
    {
      ownedWorkspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Personal" }],
    },
    {
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:fail");
        return { ok: false, error: "Auth unavailable" };
      },
      recordAudit: async (entry) => {
        if (entry.action === "user_permanent_delete_failed") {
          calls.push("audit:failed:throw");
          throw new Error("audit_logs connection lost");
        }
        calls.push(`audit:${entry.action}`);
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Failure audit fallback test",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /Auth unavailable/);
  assert.match(res.message, /failure audit logging failed and needs attention/i);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].details.targetUserId, TARGET_ID);
  assert.equal(diagnostics[0].details.membershipsRestored, true);
  assert.equal(diagnostics[0].details.transfersRolledBack, 1);
  assert.equal("targetEmail" in diagnostics[0].details, false);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    "removeMemberships",
    "deleteAuthUser:fail",
    "restoreMemberships",
    "rollbackTransfers:1",
    "audit:failed:throw",
  ]);
});

test("27. verifies per-workspace try/catch in rollbackWorkspaceTransfers and GET DIAGNOSTICS ROW_COUNT in migration", () => {
  const migrationSql = fs.readFileSync(
    path.resolve(
      "supabase/migrations/20261205000001_platform_workspace_ownership_transfer_rpc.sql",
    ),
    "utf8",
  );
  assert.match(migrationSql, /get diagnostics v_mem_row_count = row_count/i);
  assert.match(migrationSql, /if v_mem_row_count <> 1 then/i);

  const actionsSrc = fs.readFileSync(
    path.resolve("src/lib/actions/super-admin-actions.ts"),
    "utf8",
  );
  assert.match(
    actionsSrc,
    /rollbackWorkspaceTransfers:[\s\S]*for \(let i = snapshots\.length - 1[\s\S]*try \{[\s\S]*platform_rollback_workspace_ownership[\s\S]*\} catch \(err\)/,
  );
});

test("28. records exact partial rollback count (2 of 3) and manualRecoveryRequired when 1 of 3 workspace rollbacks fails", async () => {
  const { deps, calls, audits } = makeHarness(
    {
      ownedWorkspaces: [
        { workspaceId: WORKSPACE_ID, workspaceName: "Personal" },
        { workspaceId: WORKSPACE_ID_2, workspaceName: "Tora developers" },
        { workspaceId: WORKSPACE_ID_3, workspaceName: "Branch Ops" },
      ],
    },
    {
      deleteAuthUser: async () => {
        calls.push("deleteAuthUser:fail");
        return { ok: false, error: "Auth unavailable" };
      },
      rollbackWorkspaceTransfers: async () => {
        calls.push("rollbackTransfers:partial");
        return {
          rolledBackWorkspaceIds: [WORKSPACE_ID_3, WORKSPACE_ID],
          failed: [
            {
              workspaceId: WORKSPACE_ID_2,
              workspaceName: "Tora developers",
              error: "RPC timeout",
            },
          ],
        };
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Partial 3-workspace rollback test",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.equal(res.code, "MANUAL_RECOVERY_REQUIRED");
  assert.match(res.message, /Manual recovery is required/i);
  assert.match(res.message, /Tora developers: RPC timeout/);
  assert.equal(audits[1].metadata.transfersRolledBack, 2);
  assert.equal(audits[1].metadata.manualRecoveryRequired, true);
  assert.deepEqual(audits[1].metadata.compensationErrors, [
    "Failed to roll back ownership of Tora developers: RPC timeout",
  ]);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:${WORKSPACE_ID}`,
    `verifyTransfer:${WORKSPACE_ID}`,
    `transfer:${WORKSPACE_ID_2}`,
    `verifyTransfer:${WORKSPACE_ID_2}`,
    `transfer:${WORKSPACE_ID_3}`,
    `verifyTransfer:${WORKSPACE_ID_3}`,
    "removeMemberships",
    "deleteAuthUser:fail",
    "restoreMemberships",
    "rollbackTransfers:partial",
    "audit:user_permanent_delete_failed",
  ]);
});

test("29. rolls back committed transfer when RPC response is lost (AmbiguousTransferError)", async () => {
  const { deps, calls, audits, getRolledBackTransfers } = makeHarness(
    {
      ownedWorkspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Personal" }],
    },
    {
      transferWorkspaceOwnership: async ({
        workspaceId,
        workspaceName,
        fromUserId,
      }) => {
        calls.push(`transfer:ambiguous:${workspaceId}`);
        throw new AmbiguousTransferError(
          `Transfer RPC response was lost for ${workspaceName} (network timeout), but ownership changed to acting Super Admin; rolling back.`,
          {
            workspaceId,
            workspaceName,
            previousOwnerUserId: fromUserId,
            previousType: "personal",
            alreadyTransferred: false,
            previousActorMembership: null,
          },
        );
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Ambiguous transfer response test",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /response was lost/i);
  assert.equal(getRolledBackTransfers().length, 1);
  assert.equal(audits[1].metadata.transfersRolledBack, 1);
  assert.equal(audits[1].metadata.manualRecoveryRequired, false);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:ambiguous:${WORKSPACE_ID}`,
    "rollbackTransfers:1",
    "audit:user_permanent_delete_failed",
  ]);
});

test("30. reports MANUAL_RECOVERY_REQUIRED and workspace identity when post-failure verification read is inconclusive", async () => {
  const { deps, calls, audits } = makeHarness(
    {
      ownedWorkspaces: [
        { workspaceId: WORKSPACE_ID, workspaceName: "Tora developers" },
      ],
    },
    {
      transferWorkspaceOwnership: async ({ workspaceId, workspaceName }) => {
        calls.push(`transfer:inconclusive:${workspaceId}`);
        throw new ManualRecoveryRequiredError(
          `Transfer RPC failed for ${workspaceName} (${workspaceId}: timeout) and post-failure ownership verification failed (DB unreachable). Manual recovery is required.`,
        );
      },
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Inconclusive verification test",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.equal(res.code, "MANUAL_RECOVERY_REQUIRED");
  assert.match(res.message, /Tora developers/);
  assert.match(res.message, /Manual recovery is required/i);
  assert.equal(audits[1].metadata.manualRecoveryRequired, true);
  assert.equal(audits[1].metadata.transfersRolledBack, 0);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    `transfer:inconclusive:${WORKSPACE_ID}`,
    "audit:user_permanent_delete_failed",
  ]);
});

test("31. executeTransferWithRecovery rejects pre-transfer owner mismatch without calling RPC", async () => {
  let rpcCalled = false;
  await assert.rejects(
    () =>
      executeTransferWithRecovery({
        workspaceId: WORKSPACE_ID,
        workspaceName: "Personal",
        fromUserId: TARGET_ID,
        toUserId: ACTOR_ID,
        readState: async () => ({
          workspace: { owner_user_id: ACTOR_ID, type: "personal" },
          actorMembership: { role: "owner", status: "active" },
        }),
        callTransferRpc: async () => {
          rpcCalled = true;
          return { data: {} };
        },
      }),
    /Workspace ownership mismatch for Personal/i,
  );
  assert.equal(rpcCalled, false);
});

test("32. executeTransferWithRecovery detects committed transfer on lost RPC response and enables rollback", async () => {
  let readCount = 0;
  const { deps, calls, audits, getRolledBackTransfers } = makeHarness(
    {
      ownedWorkspaces: [{ workspaceId: WORKSPACE_ID, workspaceName: "Personal" }],
    },
    {
      transferWorkspaceOwnership: ({ workspaceId, workspaceName, fromUserId, toUserId }) =>
        executeTransferWithRecovery({
          workspaceId,
          workspaceName,
          fromUserId,
          toUserId,
          readState: async () => {
            readCount += 1;
            if (readCount === 1) {
              return {
                workspace: { owner_user_id: TARGET_ID, type: "personal" },
                actorMembership: null,
              };
            }
            return {
              workspace: { owner_user_id: ACTOR_ID, type: "company" },
              actorMembership: { role: "owner", status: "active" },
            };
          },
          callTransferRpc: async () => {
            throw new Error("504 Gateway Timeout");
          },
        }),
    },
  );

  const res = await executePermanentUserDeletion(
    {
      userId: TARGET_ID,
      confirmEmail: "member@example.com",
      reason: "Action-level lost RPC response test",
    },
    deps,
  );

  assert.equal(res.status, "error");
  assert.match(res.message, /504 Gateway Timeout/);
  assert.equal(getRolledBackTransfers().length, 1);
  assert.equal(getRolledBackTransfers()[0].previousOwnerUserId, TARGET_ID);
  assert.equal(getRolledBackTransfers()[0].previousType, "personal");
  assert.equal(getRolledBackTransfers()[0].previousActorMembership, null);
  assert.equal(audits[1].metadata.transfersRolledBack, 1);
  assert.equal(audits[1].metadata.manualRecoveryRequired, false);
  assert.deepEqual(calls, [
    "audit:user_permanent_delete_initiated",
    "rollbackTransfers:1",
    "audit:user_permanent_delete_failed",
  ]);
});

test("33. executeTransferWithRecovery classifies unchanged owner and unchanged membership as normal failure", async () => {
  await assert.rejects(
    () =>
      executeTransferWithRecovery({
        workspaceId: WORKSPACE_ID,
        workspaceName: "Tora developers",
        fromUserId: TARGET_ID,
        toUserId: ACTOR_ID,
        readState: async () => ({
          workspace: { owner_user_id: TARGET_ID, type: "company" },
          actorMembership: { role: "viewer", status: "active" },
        }),
        callTransferRpc: async () => ({ error: "RPC permission denied" }),
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err instanceof ManualRecoveryRequiredError, false);
      assert.equal(err instanceof AmbiguousTransferError, false);
      assert.match(err.message, /Failed to transfer ownership of Tora developers: RPC permission denied/);
      return true;
    },
  );
});

test("34. executeTransferWithRecovery classifies mismatched post-failure membership as MANUAL_RECOVERY_REQUIRED", async () => {
  let readCount = 0;
  await assert.rejects(
    () =>
      executeTransferWithRecovery({
        workspaceId: WORKSPACE_ID,
        workspaceName: "Personal",
        fromUserId: TARGET_ID,
        toUserId: ACTOR_ID,
        readState: async () => {
          readCount += 1;
          if (readCount === 1) {
            return {
              workspace: { owner_user_id: TARGET_ID, type: "personal" },
              actorMembership: null,
            };
          }
          return {
            workspace: { owner_user_id: ACTOR_ID, type: "company" },
            actorMembership: { role: "member", status: "active" },
          };
        },
        callTransferRpc: async () => ({ error: "Connection reset" }),
      }),
    (err: unknown) => {
      assert.ok(err instanceof ManualRecoveryRequiredError);
      assert.equal(err.code, "MANUAL_RECOVERY_REQUIRED");
      assert.match(err.message, /Personal/);
      assert.match(err.message, /post-failure state is inconsistent/i);
      return true;
    },
  );
});

test("35. executeTransferWithRecovery classifies inconclusive post-failure verification read as MANUAL_RECOVERY_REQUIRED", async () => {
  let readCount = 0;
  await assert.rejects(
    () =>
      executeTransferWithRecovery({
        workspaceId: WORKSPACE_ID,
        workspaceName: "Tora developers",
        fromUserId: TARGET_ID,
        toUserId: ACTOR_ID,
        readState: async () => {
          readCount += 1;
          if (readCount === 1) {
            return {
              workspace: { owner_user_id: TARGET_ID, type: "company" },
              actorMembership: null,
            };
          }
          throw new Error("Admin DB read timeout");
        },
        callTransferRpc: async () => ({ error: "RPC timeout" }),
      }),
    (err: unknown) => {
      assert.ok(err instanceof ManualRecoveryRequiredError);
      assert.equal(err.code, "MANUAL_RECOVERY_REQUIRED");
      assert.match(err.message, /Tora developers/);
      assert.match(err.message, /Admin DB read timeout/);
      return true;
    },
  );
});
