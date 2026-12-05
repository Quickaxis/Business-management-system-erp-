import { z } from "zod";

export const deletePlatformUserSchema = z.object({
  userId: z.string().uuid("Invalid target user ID."),
  confirmEmail: z
    .string()
    .trim()
    .min(1, "Confirmation email is required.")
    .max(320, "Confirmation email is too long."),
  reason: z
    .string()
    .trim()
    .min(5, "Deletion reason must be at least 5 characters.")
    .max(500, "Deletion reason must be 500 characters or fewer."),
});

export type DeletePlatformUserInput = z.infer<typeof deletePlatformUserSchema>;

export interface UserDeletionWorkspaceRef {
  workspaceId: string;
  workspaceName: string;
}

export interface UserDeletionMembershipRow {
  id?: string;
  workspace_id: string;
  user_id: string;
  role: string;
  status: string;
}

export interface UserDeletionTargetState {
  exists: boolean;
  userId: string;
  email: string;
  fullName: string;
  accountStatus: "active" | "suspended" | "missing_profile";
  isPlatformAdmin: boolean;
  ownedWorkspaces: UserDeletionWorkspaceRef[];
  lastOwnerWorkspaces: UserDeletionWorkspaceRef[];
  approvalRequestCount: number;
  approvalDecisionCount: number;
  memberships: UserDeletionMembershipRow[];
}

export interface UserDeletionEligibilityInput {
  actorUserId: string;
  target: UserDeletionTargetState;
  confirmEmail: string;
  reason: string;
}

export interface WorkspaceTransferSnapshot {
  workspaceId: string;
  workspaceName: string;
  previousOwnerUserId: string | null;
  previousType?: string;
  alreadyTransferred?: boolean;
  previousActorMembership: {
    role: string;
    status: string;
  } | null;
}

export interface WorkspaceRollbackFailure {
  workspaceId: string;
  workspaceName: string;
  error: string;
}

export interface WorkspaceRollbackResult {
  rolledBackWorkspaceIds: string[];
  failed: WorkspaceRollbackFailure[];
}

export interface UserDeletionEligibilityResult {
  allowed: boolean;
  code?:
    | "SELF_DELETE_FORBIDDEN"
    | "USER_NOT_FOUND"
    | "PLATFORM_ADMIN_PROTECTED"
    | "APPROVAL_HISTORY_RESTRICTED"
    | "EMAIL_MISMATCH"
    | "INVALID_REASON";
  reason?: string;
}

export interface SupabaseAuthErrorLike {
  message?: string;
  status?: number;
  code?: string;
}

export function isAuthUserNotFoundError(
  error: SupabaseAuthErrorLike | null | undefined,
): boolean {
  if (!error) return false;
  if (error.status === 404) return true;
  if (error.code === "user_not_found") return true;
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("user not found") || msg.includes("user_not_found");
}

export interface TargetStateQueryAdapter {
  getAuthUser: (userId: string) => Promise<{
    user: {
      id: string;
      email?: string | null;
      user_metadata?: Record<string, unknown> | null;
    } | null;
    error: SupabaseAuthErrorLike | null;
  }>;
  getProfile: (userId: string) => Promise<{
    data: { full_name?: string; account_status?: string } | null;
    error: { message?: string } | null;
  }>;
  getPlatformAdmin: (userId: string) => Promise<{
    data: { status?: string } | null;
    error: { message?: string } | null;
  }>;
  getOwnedWorkspaces: (userId: string) => Promise<{
    data: Array<{ id: string; name: string }> | null;
    error: { message?: string } | null;
  }>;
  getWorkspaceMemberships: (userId: string) => Promise<{
    data: UserDeletionMembershipRow[] | null;
    error: { message?: string } | null;
  }>;
  getApprovalRequestCount: (userId: string) => Promise<{
    count: number | null;
    error: { message?: string } | null;
  }>;
  getApprovalDecisionCount: (userId: string) => Promise<{
    count: number | null;
    error: { message?: string } | null;
  }>;
  getOtherActiveOwnerCount: (
    workspaceId: string,
    excludeUserId: string,
  ) => Promise<{
    count: number | null;
    error: { message?: string } | null;
  }>;
  getWorkspaceName: (workspaceId: string) => Promise<{
    data: { name?: string } | null;
    error: { message?: string } | null;
  }>;
}

export class EligibilityCheckFailedError extends Error {
  readonly code = "ELIGIBILITY_CHECK_FAILED" as const;
  constructor(message: string) {
    super(message);
    this.name = "EligibilityCheckFailedError";
  }
}

export class ManualRecoveryRequiredError extends Error {
  readonly code = "MANUAL_RECOVERY_REQUIRED" as const;
  constructor(message: string) {
    super(message);
    this.name = "ManualRecoveryRequiredError";
  }
}

export class AmbiguousTransferError extends Error {
  readonly recoverableSnapshot: WorkspaceTransferSnapshot;
  constructor(message: string, recoverableSnapshot: WorkspaceTransferSnapshot) {
    super(message);
    this.name = "AmbiguousTransferError";
    this.recoverableSnapshot = recoverableSnapshot;
  }
}

export interface TransferWorkspaceAndActorState {
  workspace: { owner_user_id: string; type: string } | null;
  actorMembership: { role: string; status: string } | null;
  error?: string | null;
}

export interface TransferRpcPayload {
  already_transferred?: boolean;
  previous_owner_user_id?: string | null;
  previous_type?: string;
  previous_actor_role?: string | null;
  previous_actor_status?: string | null;
}

function isSameActorMembership(
  a: { role: string; status: string } | null,
  b: { role: string; status: string } | null,
): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.role === b.role && a.status === b.status;
}

/**
 * Executes a workspace ownership transfer RPC with pre-transfer owner validation
 * and post-failure state classification for safe ambiguous-outcome recovery.
 */
export async function executeTransferWithRecovery(params: {
  workspaceId: string;
  workspaceName: string;
  fromUserId: string;
  toUserId: string;
  readState: (
    workspaceId: string,
    actorUserId: string,
  ) => Promise<TransferWorkspaceAndActorState>;
  callTransferRpc: () => Promise<
    { data: TransferRpcPayload; error?: never } | { data?: never; error: string }
  >;
}): Promise<WorkspaceTransferSnapshot> {
  const {
    workspaceId,
    workspaceName,
    fromUserId,
    toUserId,
    readState,
    callTransferRpc,
  } = params;

  const preState = await readState(workspaceId, toUserId);
  if (preState.error || !preState.workspace) {
    throw new Error(
      `Failed to load pre-transfer state for ${workspaceName}: ${preState.error || "Workspace not found"}`,
    );
  }

  const preTransferOwner = preState.workspace.owner_user_id;
  const preTransferType = preState.workspace.type;
  const preActorMembership = preState.actorMembership;

  if (preTransferOwner !== fromUserId) {
    throw new Error(
      `Workspace ownership mismatch for ${workspaceName}: expected current owner ${fromUserId}, found ${preTransferOwner}.`,
    );
  }

  let rpcErrorMsg: string | null = null;
  let rpcData: TransferRpcPayload | null = null;

  try {
    const rpcRes = await callTransferRpc();
    if ("error" in rpcRes && rpcRes.error !== undefined) {
      rpcErrorMsg = rpcRes.error;
    } else if (rpcRes.data) {
      rpcData = rpcRes.data;
    } else {
      rpcErrorMsg = "Unable to transfer workspace ownership.";
    }
  } catch (err) {
    rpcErrorMsg =
      err instanceof Error ? err.message : "Transfer RPC transport error.";
  }

  if (rpcErrorMsg !== null) {
    let postState: TransferWorkspaceAndActorState;
    try {
      postState = await readState(workspaceId, toUserId);
    } catch (reReadErr) {
      const msg =
        reReadErr instanceof Error
          ? reReadErr.message
          : "Verification read transport error";
      throw new ManualRecoveryRequiredError(
        `Transfer RPC failed for ${workspaceName} (${workspaceId}: ${rpcErrorMsg}) and post-failure verification failed (${msg}). Manual recovery is required.`,
      );
    }

    if (postState.error || !postState.workspace) {
      throw new ManualRecoveryRequiredError(
        `Transfer RPC failed for ${workspaceName} (${workspaceId}: ${rpcErrorMsg}) and post-failure verification failed (${postState.error || "Workspace not found"}). Manual recovery is required.`,
      );
    }

    const postOwner = postState.workspace.owner_user_id;
    const postMem = postState.actorMembership;

    if (
      postOwner === preTransferOwner &&
      isSameActorMembership(postMem, preActorMembership)
    ) {
      throw new Error(
        `Failed to transfer ownership of ${workspaceName}: ${rpcErrorMsg}`,
      );
    }

    if (
      postOwner === toUserId &&
      postMem?.role === "owner" &&
      postMem?.status === "active"
    ) {
      throw new AmbiguousTransferError(
        `Transfer RPC response was lost for ${workspaceName} (${rpcErrorMsg}), but ownership changed to acting Super Admin; rolling back.`,
        {
          workspaceId,
          workspaceName,
          previousOwnerUserId: preTransferOwner,
          previousType: preTransferType,
          alreadyTransferred: false,
          previousActorMembership: preActorMembership,
        },
      );
    }

    throw new ManualRecoveryRequiredError(
      `Transfer RPC failed for ${workspaceName} (${workspaceId}: ${rpcErrorMsg}) and post-failure state is inconsistent (owner=${postOwner}, actorRole=${postMem?.role ?? "none"}, actorStatus=${postMem?.status ?? "none"}). Manual recovery is required.`,
    );
  }

  const payload = rpcData ?? {};
  return {
    workspaceId,
    workspaceName,
    previousOwnerUserId: payload.already_transferred
      ? null
      : (payload.previous_owner_user_id ?? fromUserId),
    previousType: payload.previous_type,
    alreadyTransferred: Boolean(payload.already_transferred),
    previousActorMembership:
      payload.previous_actor_role && payload.previous_actor_status
        ? {
            role: payload.previous_actor_role,
            status: payload.previous_actor_status,
          }
        : null,
  };
}

/**
 * Loads target user state with strict fail-closed error checking on every
 * safety-critical query. Any query error throws EligibilityCheckFailedError
 * instead of defaulting to empty/zero values.
 */
export async function loadUserDeletionTargetState(
  userId: string,
  adapter: TargetStateQueryAdapter,
): Promise<UserDeletionTargetState> {
  const { user: authUser, error: authErr } = await adapter.getAuthUser(userId);

  if (authErr) {
    if (isAuthUserNotFoundError(authErr)) {
      return {
        exists: false,
        userId,
        email: "",
        fullName: "",
        accountStatus: "missing_profile",
        isPlatformAdmin: false,
        ownedWorkspaces: [],
        lastOwnerWorkspaces: [],
        approvalRequestCount: 0,
        approvalDecisionCount: 0,
        memberships: [],
      };
    }
    throw new EligibilityCheckFailedError(
      `ELIGIBILITY_CHECK_FAILED: Unable to verify Auth user state (${authErr.message || "Auth API error"}).`,
    );
  }

  if (!authUser) {
    return {
      exists: false,
      userId,
      email: "",
      fullName: "",
      accountStatus: "missing_profile",
      isPlatformAdmin: false,
      ownedWorkspaces: [],
      lastOwnerWorkspaces: [],
      approvalRequestCount: 0,
      approvalDecisionCount: 0,
      memberships: [],
    };
  }

  const [
    profileRes,
    adminRes,
    ownedWsRes,
    membershipRes,
    approvalReqRes,
    approvalDecRes,
  ] = await Promise.all([
    adapter.getProfile(userId),
    adapter.getPlatformAdmin(userId),
    adapter.getOwnedWorkspaces(userId),
    adapter.getWorkspaceMemberships(userId),
    adapter.getApprovalRequestCount(userId),
    adapter.getApprovalDecisionCount(userId),
  ]);

  if (profileRes.error) {
    throw new EligibilityCheckFailedError(
      `ELIGIBILITY_CHECK_FAILED: Unable to verify profile state (${profileRes.error.message || "DB error"}).`,
    );
  }
  if (adminRes.error) {
    throw new EligibilityCheckFailedError(
      `ELIGIBILITY_CHECK_FAILED: Unable to verify platform_admins state (${adminRes.error.message || "DB error"}).`,
    );
  }
  if (ownedWsRes.error) {
    throw new EligibilityCheckFailedError(
      `ELIGIBILITY_CHECK_FAILED: Unable to verify workspaces ownership (${ownedWsRes.error.message || "DB error"}).`,
    );
  }
  if (membershipRes.error) {
    throw new EligibilityCheckFailedError(
      `ELIGIBILITY_CHECK_FAILED: Unable to verify workspace_members state (${membershipRes.error.message || "DB error"}).`,
    );
  }
  if (approvalReqRes.error) {
    throw new EligibilityCheckFailedError(
      `ELIGIBILITY_CHECK_FAILED: Unable to verify approval_requests history (${approvalReqRes.error.message || "DB error"}).`,
    );
  }
  if (approvalDecRes.error) {
    throw new EligibilityCheckFailedError(
      `ELIGIBILITY_CHECK_FAILED: Unable to verify approval_decisions history (${approvalDecRes.error.message || "DB error"}).`,
    );
  }

  const memberships = membershipRes.data ?? [];
  const ownedWorkspaces: UserDeletionWorkspaceRef[] = (
    ownedWsRes.data ?? []
  ).map((w) => ({
    workspaceId: w.id,
    workspaceName: w.name,
  }));

  const activeOwnerMemberships = memberships.filter(
    (m) => m.role === "owner" && m.status === "active",
  );

  const lastOwnerWorkspaces: UserDeletionWorkspaceRef[] = [];
  for (const m of activeOwnerMemberships) {
    const [otherOwnersRes, wsRowRes] = await Promise.all([
      adapter.getOtherActiveOwnerCount(m.workspace_id, userId),
      adapter.getWorkspaceName(m.workspace_id),
    ]);

    if (otherOwnersRes.error) {
      throw new EligibilityCheckFailedError(
        `ELIGIBILITY_CHECK_FAILED: Unable to verify remaining owners for workspace (${otherOwnersRes.error.message || "DB error"}).`,
      );
    }
    if (wsRowRes.error) {
      throw new EligibilityCheckFailedError(
        `ELIGIBILITY_CHECK_FAILED: Unable to verify workspace details (${wsRowRes.error.message || "DB error"}).`,
      );
    }

    if ((otherOwnersRes.count ?? 0) === 0) {
      lastOwnerWorkspaces.push({
        workspaceId: m.workspace_id,
        workspaceName: wsRowRes.data?.name ?? m.workspace_id,
      });
    }
  }

  const profile = profileRes.data;
  const accountStatus: UserDeletionTargetState["accountStatus"] = !profile
    ? "missing_profile"
    : profile.account_status === "suspended"
      ? "suspended"
      : "active";

  return {
    exists: true,
    userId: authUser.id,
    email: authUser.email ?? "",
    fullName:
      profile?.full_name?.trim() ||
      (typeof authUser.user_metadata?.full_name === "string"
        ? authUser.user_metadata.full_name.trim()
        : "") ||
      authUser.email?.split("@")[0] ||
      "User",
    accountStatus,
    isPlatformAdmin: adminRes.data?.status === "active",
    ownedWorkspaces,
    lastOwnerWorkspaces,
    approvalRequestCount: approvalReqRes.count ?? 0,
    approvalDecisionCount: approvalDecRes.count ?? 0,
    memberships,
  };
}

export function normalizeEmailForMatch(email: string): string {
  return email.trim().toLowerCase();
}

export function evaluateUserDeletionEligibility(
  input: UserDeletionEligibilityInput,
): UserDeletionEligibilityResult {
  const { actorUserId, target, confirmEmail, reason } = input;

  if (actorUserId === target.userId) {
    return {
      allowed: false,
      code: "SELF_DELETE_FORBIDDEN",
      reason:
        "Self-deletion is prohibited. Another Super Admin must manage your account.",
    };
  }

  if (!target.exists) {
    return {
      allowed: false,
      code: "USER_NOT_FOUND",
      reason: "Target user account was not found or has already been deleted.",
    };
  }

  if (target.isPlatformAdmin) {
    return {
      allowed: false,
      code: "PLATFORM_ADMIN_PROTECTED",
      reason:
        "Protected Platform Super Admin accounts cannot be deleted. Revoke platform admin access first.",
    };
  }

  if (target.approvalRequestCount > 0 || target.approvalDecisionCount > 0) {
    return {
      allowed: false,
      code: "APPROVAL_HISTORY_RESTRICTED",
      reason:
        "Cannot delete user because they have retained approval requests or decisions in workspace audit history. Suspend the account instead.",
    };
  }

  if (
    normalizeEmailForMatch(confirmEmail) !==
    normalizeEmailForMatch(target.email)
  ) {
    return {
      allowed: false,
      code: "EMAIL_MISMATCH",
      reason:
        "Confirmation email does not match the target user's login email.",
    };
  }

  if (reason.trim().length < 5) {
    return {
      allowed: false,
      code: "INVALID_REASON",
      reason: "Deletion reason must be at least 5 characters.",
    };
  }

  return { allowed: true };
}

export function collectWorkspacesNeedingOwnershipTransfer(
  target: UserDeletionTargetState,
): UserDeletionWorkspaceRef[] {
  const byId = new Map<string, UserDeletionWorkspaceRef>();
  for (const w of target.ownedWorkspaces) {
    byId.set(w.workspaceId, w);
  }
  for (const w of target.lastOwnerWorkspaces) {
    if (!byId.has(w.workspaceId)) {
      byId.set(w.workspaceId, w);
    }
  }
  return Array.from(byId.values());
}

export interface UserDeletionAuditEntry {
  actorUserId: string;
  actorName: string;
  action:
    | "user_permanent_delete_initiated"
    | "user_permanent_delete_completed"
    | "user_permanent_delete_failed";
  targetUserId: string;
  targetLabel: string;
  reason: string;
  metadata: Record<string, unknown>;
}

export interface UserDeletionDeps {
  requireSuperAdmin: () => Promise<
    | { ok: true; actorUserId: string; actorName: string }
    | { ok: false; error: string }
  >;
  loadTargetUserState: (userId: string) => Promise<UserDeletionTargetState>;
  recordAudit: (entry: UserDeletionAuditEntry) => Promise<void>;
  transferWorkspaceOwnership: (params: {
    workspaceId: string;
    workspaceName: string;
    fromUserId: string;
    toUserId: string;
    reason: string;
  }) => Promise<WorkspaceTransferSnapshot>;
  verifyWorkspaceOwnershipTransfer: (params: {
    workspaceId: string;
    expectedOwnerUserId: string;
    requireOwnerRowUpdate: boolean;
  }) => Promise<boolean>;
  rollbackWorkspaceTransfers: (
    snapshots: WorkspaceTransferSnapshot[],
    actorUserId: string,
  ) => Promise<WorkspaceRollbackResult>;
  removeWorkspaceMemberships: (userId: string) => Promise<void>;
  restoreWorkspaceMemberships: (
    rows: UserDeletionMembershipRow[],
  ) => Promise<void>;
  deleteAuthUser: (
    userId: string,
  ) => Promise<
    { ok: true } | { ok: false; error: string; notFound?: boolean }
  >;
  verifyAuthUserAbsent?: (userId: string) => Promise<boolean>;
  cleanupOrphanedProfileIfPresent: (userId: string) => Promise<void>;
  logDiagnostic?: (message: string, details: Record<string, unknown>) => void;
}

export interface ExecuteUserDeletionResult {
  status: "success" | "error";
  code?: string;
  message: string;
  data?: {
    userId: string;
    email: string;
    transferredWorkspaceCount?: number;
    alreadyDeleted?: boolean;
    cleanupWarning?: string;
    auditWarning?: boolean;
    manualRecoveryRequired?: boolean;
  };
}

interface CompensationOutcome {
  membershipsRestored: boolean;
  transfersRolledBack: number;
  compensationErrors: string[];
  manualRecoveryRequired: boolean;
}

async function runPreAuthCompensation(params: {
  target: UserDeletionTargetState;
  membershipsRemoved: boolean;
  transferSnapshots: WorkspaceTransferSnapshot[];
  actorUserId: string;
  deps: UserDeletionDeps;
}): Promise<CompensationOutcome> {
  const { target, membershipsRemoved, transferSnapshots, actorUserId, deps } =
    params;
  const compensationErrors: string[] = [];
  let membershipsRestored = false;
  let transfersRolledBack = 0;

  if (membershipsRemoved) {
    try {
      await deps.restoreWorkspaceMemberships(target.memberships);
      membershipsRestored = true;
    } catch (err) {
      compensationErrors.push(
        err instanceof Error
          ? err.message
          : "Failed to restore target user's workspace memberships.",
      );
    }
  }

  const rollbackEligibleCount = transferSnapshots.filter(
    (s) => !s.alreadyTransferred,
  ).length;

  if (transferSnapshots.length > 0 && rollbackEligibleCount > 0) {
    try {
      const rollbackRes = await deps.rollbackWorkspaceTransfers(
        transferSnapshots,
        actorUserId,
      );
      transfersRolledBack = rollbackRes.rolledBackWorkspaceIds.length;
      for (const failure of rollbackRes.failed) {
        compensationErrors.push(
          `Failed to roll back ownership of ${failure.workspaceName}: ${failure.error}`,
        );
      }
    } catch (err) {
      compensationErrors.push(
        err instanceof Error
          ? err.message
          : "Failed to roll back transferred workspace ownership.",
      );
    }
  }

  return {
    membershipsRestored,
    transfersRolledBack,
    compensationErrors,
    manualRecoveryRequired: compensationErrors.length > 0,
  };
}

async function recordFailureAuditSafely(params: {
  deps: UserDeletionDeps;
  entry: UserDeletionAuditEntry;
  comp: CompensationOutcome;
}): Promise<boolean> {
  const { deps, entry, comp } = params;
  try {
    await deps.recordAudit(entry);
    return false;
  } catch (auditErr) {
    const diag =
      deps.logDiagnostic ?? ((msg, details) => console.error(msg, details));
    diag("[super-admin/user-deletion] Failure audit logging failed", {
      targetUserId: entry.targetUserId,
      actorUserId: entry.actorUserId,
      membershipsRestored: comp.membershipsRestored,
      transfersRolledBack: comp.transfersRolledBack,
      manualRecoveryRequired: comp.manualRecoveryRequired,
      error:
        auditErr instanceof Error ? auditErr.message : "Audit insert error",
    });
    return true;
  }
}

// Single-isolate in-memory lock only; does NOT provide cross-instance distributed locking.
const inFlightUserDeletions = new Set<string>();

export async function executePermanentUserDeletion(
  rawInput: unknown,
  deps: UserDeletionDeps,
): Promise<ExecuteUserDeletionResult> {
  const parsed = deletePlatformUserSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Invalid input.",
    };
  }

  const auth = await deps.requireSuperAdmin();
  if (!auth.ok) {
    return {
      status: "error",
      message: auth.error,
    };
  }

  const { userId, confirmEmail, reason } = parsed.data;

  if (inFlightUserDeletions.has(userId)) {
    return {
      status: "error",
      message: "A deletion request for this user is already in progress.",
    };
  }

  inFlightUserDeletions.add(userId);
  try {
    let target: UserDeletionTargetState;
    try {
      target = await deps.loadTargetUserState(userId);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "ELIGIBILITY_CHECK_FAILED: Unable to verify account deletion eligibility.";
      return {
        status: "error",
        code: "ELIGIBILITY_CHECK_FAILED",
        message: msg,
      };
    }

    const eligibility = evaluateUserDeletionEligibility({
      actorUserId: auth.actorUserId,
      target,
      confirmEmail,
      reason,
    });

    if (!eligibility.allowed) {
      return {
        status: "error",
        code: eligibility.code,
        message: eligibility.reason ?? "User deletion is not permitted.",
      };
    }

    const targetLabel = target.email || target.fullName || target.userId;
    const workspaceSummary = target.memberships.map((m) => ({
      workspaceId: m.workspace_id,
      role: m.role,
      status: m.status,
    }));
    const workspacesToTransfer =
      collectWorkspacesNeedingOwnershipTransfer(target);
    const ownedWorkspaceIds = new Set(
      target.ownedWorkspaces.map((w) => w.workspaceId),
    );

    // Record intent in immutable platform audit logs BEFORE destructive action.
    await deps.recordAudit({
      actorUserId: auth.actorUserId,
      actorName: auth.actorName,
      action: "user_permanent_delete_initiated",
      targetUserId: target.userId,
      targetLabel,
      reason,
      metadata: {
        targetEmail: target.email,
        targetFullName: target.fullName,
        previousAccountStatus: target.accountStatus,
        membershipCount: target.memberships.length,
        memberships: workspaceSummary,
        workspacesToTransfer: workspacesToTransfer.map((w) => ({
          workspaceId: w.workspaceId,
          workspaceName: w.workspaceName,
        })),
      },
    });

    let membershipsRemoved = false;
    let authDeletionConfirmed = false;
    let idempotentAlreadyDeleted = false;
    const transferSnapshots: WorkspaceTransferSnapshot[] = [];

    try {
      for (const ws of workspacesToTransfer) {
        const snap = await deps.transferWorkspaceOwnership({
          workspaceId: ws.workspaceId,
          workspaceName: ws.workspaceName,
          fromUserId: target.userId,
          toUserId: auth.actorUserId,
          reason,
        });
        transferSnapshots.push(snap);

        const verified = await deps.verifyWorkspaceOwnershipTransfer({
          workspaceId: ws.workspaceId,
          expectedOwnerUserId: auth.actorUserId,
          requireOwnerRowUpdate: ownedWorkspaceIds.has(ws.workspaceId),
        });
        if (!verified) {
          throw new Error(
            `Ownership transfer verification failed for workspace ${ws.workspaceName}.`,
          );
        }
      }

      if (target.memberships.length > 0) {
        await deps.removeWorkspaceMemberships(target.userId);
        membershipsRemoved = true;
      }

      const deleteRes = await deps.deleteAuthUser(target.userId);
      if (deleteRes.ok) {
        authDeletionConfirmed = true;
      } else {
        const looksNotFound =
          Boolean(deleteRes.notFound) ||
          isAuthUserNotFoundError({ message: deleteRes.error });

        if (looksNotFound && deps.verifyAuthUserAbsent) {
          const confirmedAbsent = await deps
            .verifyAuthUserAbsent(target.userId)
            .catch(() => false);
          if (confirmedAbsent) {
            authDeletionConfirmed = true;
            idempotentAlreadyDeleted = true;
          }
        }

        if (!authDeletionConfirmed) {
          // Auth deletion definitely did not happen (or user still exists): safe to restore memberships and transfers.
          const comp = await runPreAuthCompensation({
            target,
            membershipsRemoved,
            transferSnapshots,
            actorUserId: auth.actorUserId,
            deps,
          });

          const failureAuditWarning = await recordFailureAuditSafely({
            deps,
            comp,
            entry: {
              actorUserId: auth.actorUserId,
              actorName: auth.actorName,
              action: "user_permanent_delete_failed",
              targetUserId: target.userId,
              targetLabel,
              reason,
              metadata: {
                targetEmail: target.email,
                error: deleteRes.error,
                membershipsRestored: comp.membershipsRestored,
                transfersRolledBack: comp.transfersRolledBack,
                manualRecoveryRequired: comp.manualRecoveryRequired,
                ...(comp.compensationErrors.length > 0
                  ? { compensationErrors: comp.compensationErrors }
                  : {}),
              },
            },
          });

          const baseError =
            deleteRes.error ||
            "Failed to delete user from authentication service.";
          const withCompMsg = comp.manualRecoveryRequired
            ? `${baseError} Manual recovery is required: ${comp.compensationErrors.join("; ")}`
            : baseError;
          return {
            status: "error",
            ...(comp.manualRecoveryRequired
              ? { code: "MANUAL_RECOVERY_REQUIRED" }
              : {}),
            message: failureAuditWarning
              ? `${withCompMsg} Notice: failure audit logging failed and needs attention.`
              : withCompMsg,
          };
        }
      }
    } catch (preAuthErr) {
      // If an ambiguous transfer RPC actually committed in DB before response was lost,
      // attach its recoverable snapshot so compensation rolls it back safely.
      if (preAuthErr instanceof AmbiguousTransferError) {
        transferSnapshots.push(preAuthErr.recoverableSnapshot);
      }

      // Only pre-Auth failures reach here; restore memberships and roll back transfers safely.
      const comp = await runPreAuthCompensation({
        target,
        membershipsRemoved,
        transferSnapshots,
        actorUserId: auth.actorUserId,
        deps,
      });

      const manualRecoveryRequired =
        comp.manualRecoveryRequired ||
        preAuthErr instanceof ManualRecoveryRequiredError;

      const errorMessage =
        preAuthErr instanceof Error
          ? preAuthErr.message
          : "Unexpected error deleting user.";

      const failureAuditWarning = await recordFailureAuditSafely({
        deps,
        comp: {
          ...comp,
          manualRecoveryRequired,
        },
        entry: {
          actorUserId: auth.actorUserId,
          actorName: auth.actorName,
          action: "user_permanent_delete_failed",
          targetUserId: target.userId,
          targetLabel,
          reason,
          metadata: {
            targetEmail: target.email,
            error: errorMessage,
            membershipsRestored: comp.membershipsRestored,
            transfersRolledBack: comp.transfersRolledBack,
            manualRecoveryRequired,
            ...(comp.compensationErrors.length > 0
              ? { compensationErrors: comp.compensationErrors }
              : {}),
          },
        },
      });

      const withCompMsg = comp.manualRecoveryRequired
        ? `${errorMessage} Manual recovery is required: ${comp.compensationErrors.join("; ")}`
        : errorMessage;

      return {
        status: "error",
        ...(manualRecoveryRequired
          ? { code: "MANUAL_RECOVERY_REQUIRED" }
          : {}),
        message: failureAuditWarning
          ? `${withCompMsg} Notice: failure audit logging failed and needs attention.`
          : withCompMsg,
      };
    }

    // --- Point of no return: Auth account is permanently deleted/absent. ---
    // Never restore memberships, roll back transfers, or report Auth deletion failure from here onward.
    let cleanupWarning: string | undefined;
    try {
      await deps.cleanupOrphanedProfileIfPresent(target.userId);
    } catch (cleanupErr) {
      cleanupWarning =
        cleanupErr instanceof Error
          ? cleanupErr.message
          : "Profile cleanup encountered a non-fatal error.";
    }

    let auditWarning = false;
    try {
      await deps.recordAudit({
        actorUserId: auth.actorUserId,
        actorName: auth.actorName,
        action: "user_permanent_delete_completed",
        targetUserId: target.userId,
        targetLabel,
        reason,
        metadata: {
          targetEmail: target.email,
          targetFullName: target.fullName,
          removedMembershipCount: target.memberships.length,
          transferredWorkspaceCount: transferSnapshots.length,
          transferredWorkspaces: transferSnapshots.map((s) => ({
            workspaceId: s.workspaceId,
            workspaceName: s.workspaceName,
          })),
          idempotentAlreadyDeleted,
          ...(cleanupWarning ? { profileCleanupWarning: cleanupWarning } : {}),
        },
      });
    } catch (auditErr) {
      auditWarning = true;
      const diag = deps.logDiagnostic ?? ((msg, details) => console.error(msg, details));
      diag("[super-admin/user-deletion] Completion audit failed after Auth deletion", {
        targetUserId: target.userId,
        actorUserId: auth.actorUserId,
        idempotentAlreadyDeleted,
        error: auditErr instanceof Error ? auditErr.message : "Audit insert error",
      });
    }

    const transferSuffix =
      transferSnapshots.length > 0
        ? ` ${transferSnapshots.length} workspace${transferSnapshots.length === 1 ? "" : "s"} transferred to your Super Admin account.`
        : "";

    const baseMsg = idempotentAlreadyDeleted
      ? `User ${target.email || target.userId} was already removed from authentication. Remaining workspace memberships were cleaned up and records preserved.${transferSuffix}`
      : `Permanently deleted user ${target.email || target.userId}.${transferSuffix} Workspaces and business records were preserved.`;

    const message = auditWarning
      ? `${baseMsg} Notice: completion audit logging failed and needs attention.`
      : baseMsg;

    return {
      status: "success",
      message,
      data: {
        userId: target.userId,
        email: target.email,
        transferredWorkspaceCount: transferSnapshots.length,
        ...(idempotentAlreadyDeleted ? { alreadyDeleted: true } : {}),
        ...(cleanupWarning ? { cleanupWarning } : {}),
        ...(auditWarning ? { auditWarning: true } : {}),
      },
    };
  } finally {
    inFlightUserDeletions.delete(userId);
  }
}
