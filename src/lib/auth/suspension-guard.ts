/**
 * Authoritative, fail-closed suspension & membership evaluation helpers shared
 * across server actions and API routes.
 */

export interface AuthErrorLike {
  code?: string;
  message?: string;
}

export interface WorkspaceStatusRow {
  id: string;
  status?: string | null;
  owner_user_id?: string | null;
}

export interface WorkspaceMemberStatusRow {
  workspace_id?: string;
  role?: string | null;
  status?: string | null;
}

export type AccessDecision =
  | { allowed: true }
  | {
      allowed: false;
      status: 401 | 403 | 503;
      code:
        | "unauthenticated"
        | "profile_check_failed"
        | "account_suspended"
        | "workspace_check_failed"
        | "workspace_unauthorized"
        | "workspace_suspended"
        | "membership_check_failed"
        | "membership_inactive";
      reason: string;
    };

/**
 * Accepts only explicit "active" status. Null/undefined is tolerated solely for
 * backward-compatible pre-016 missing-column fallbacks; empty strings and any
 * non-"active" status values (suspended, inactive, disabled, pending, etc.)
 * are strictly rejected.
 */
function isPermittedActiveStatus(status: string | null | undefined): boolean {
  if (status === null || status === undefined) {
    return true;
  }
  return status === "active";
}

export function evaluateActiveUserAccess({
  userId,
  profileAccountStatus,
  profileError,
}: {
  userId: string | null | undefined;
  profileAccountStatus?: string | null;
  profileError?: AuthErrorLike | null;
}): AccessDecision {
  if (!userId) {
    return {
      allowed: false,
      status: 401,
      code: "unauthenticated",
      reason: "Your session has expired. Please sign in again.",
    };
  }

  if (profileError) {
    return {
      allowed: false,
      status: 503,
      code: "profile_check_failed",
      reason: "Unable to verify account status. Please try again.",
    };
  }

  if (!isPermittedActiveStatus(profileAccountStatus)) {
    return {
      allowed: false,
      status: 403,
      code: "account_suspended",
      reason:
        "Your account has been temporarily suspended by Platform Administration.",
    };
  }

  return { allowed: true };
}

export function evaluateActiveAccountAndWorkspaceAccess({
  userId,
  profileAccountStatus,
  profileError,
  workspaceRecord,
  workspaceError,
  membershipRecord,
  membershipError,
}: {
  userId: string | null | undefined;
  profileAccountStatus?: string | null;
  profileError?: AuthErrorLike | null;
  workspaceRecord: WorkspaceStatusRow | null | undefined;
  workspaceError?: AuthErrorLike | null;
  membershipRecord?: WorkspaceMemberStatusRow | null;
  membershipError?: AuthErrorLike | null;
}): AccessDecision {
  const userCheck = evaluateActiveUserAccess({
    userId,
    profileAccountStatus,
    profileError,
  });
  if (!userCheck.allowed) {
    return userCheck;
  }

  if (workspaceError) {
    return {
      allowed: false,
      status: 503,
      code: "workspace_check_failed",
      reason: "Unable to verify workspace status. Please try again.",
    };
  }

  if (!workspaceRecord) {
    return {
      allowed: false,
      status: 403,
      code: "workspace_unauthorized",
      reason: "You are not authorized for the selected workspace.",
    };
  }

  if (!isPermittedActiveStatus(workspaceRecord.status)) {
    return {
      allowed: false,
      status: 403,
      code: "workspace_suspended",
      reason:
        "This workspace is currently suspended by Platform Administration.",
    };
  }

  if (membershipError) {
    return {
      allowed: false,
      status: 503,
      code: "membership_check_failed",
      reason: "Unable to verify workspace membership. Please try again.",
    };
  }

  const isOwner = workspaceRecord.owner_user_id === userId;
  const isActiveMember = membershipRecord?.status === "active";
  if (!isOwner && !isActiveMember) {
    return {
      allowed: false,
      status: 403,
      code: "membership_inactive",
      reason: "You are not an active member of the selected workspace.",
    };
  }

  return { allowed: true };
}

export function filterAuthorizedActiveWorkspaceIds({
  requestedIds,
  userId,
  profileAccountStatus,
  profileError,
  workspaceRows,
  workspaceError,
  memberWorkspaceIds,
  memberError,
}: {
  requestedIds: readonly string[];
  userId: string | null | undefined;
  profileAccountStatus?: string | null;
  profileError?: AuthErrorLike | null;
  workspaceRows: readonly WorkspaceStatusRow[] | null | undefined;
  workspaceError?: AuthErrorLike | null;
  memberWorkspaceIds: ReadonlySet<string>;
  memberError?: AuthErrorLike | null;
}): {
  allowed: boolean;
  status: 200 | 401 | 403 | 503;
  workspaceIds: string[];
  error?: string;
} {
  const userCheck = evaluateActiveUserAccess({
    userId,
    profileAccountStatus,
    profileError,
  });
  if (!userCheck.allowed) {
    return {
      allowed: false,
      status: userCheck.status,
      workspaceIds: [],
      error: userCheck.reason,
    };
  }

  if (workspaceError || memberError) {
    return {
      allowed: false,
      status: 503,
      workspaceIds: [],
      error: "Unable to verify workspace authorization.",
    };
  }

  const requestedSet = new Set(requestedIds);
  const activeAuthorizedIds = (workspaceRows ?? [])
    .filter((ws) => {
      if (!requestedSet.has(ws.id)) return false;
      if (!isPermittedActiveStatus(ws.status)) return false;
      return ws.owner_user_id === userId || memberWorkspaceIds.has(ws.id);
    })
    .map((ws) => ws.id);

  return {
    allowed: true,
    status: 200,
    workspaceIds: activeAuthorizedIds,
  };
}

