import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createRedactedPlatformSystemHealthSnapshot,
  evaluatePlatformAdminRevocation,
  evaluatePlatformSuperAdminAccess,
  evaluatePlatformUserStatusChange,
  executeAuthorizedPlatformHealthCheck,
  PLATFORM_AUDIT_ACTION_LABELS,
  sanitizePlatformAuditMetadata,
} from "./super-admin-utils.ts";
import {
  platformAdminGrantSchema,
  platformAdminRevokeSchema,
  platformUserStatusSchema,
  platformWorkspaceStatusSchema,
} from "../validation/business-schemas.ts";

describe("Platform Super Admin authorization & workspace separation", () => {
  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";

  it("never treats workspace ownership or admin roles as Platform Super Admin", () => {
    const unauth = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: null,
      platformAdminRecord: null,
    });
    assert.equal(unauth.allowed, false);

    // Ordinary workspace owner (no platform_admins row) strictly denied
    const workspaceOwnerOnly = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: userA,
      platformAdminRecord: null,
      profileAccountStatus: "active",
    });
    assert.equal(workspaceOwnerOnly.allowed, false);
    assert.match(workspaceOwnerOnly.reason ?? "", /workspace ownership/i);

    // Mismatched admin record ID blocked
    const mismatch = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: userA,
      platformAdminRecord: {
        userId: userB,
        role: "super_admin",
        status: "active",
      },
    });
    assert.equal(mismatch.allowed, false);
  });

  it("blocks revoked platform admins and suspended accounts even if a platform row exists", () => {
    const revoked = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: userA,
      platformAdminRecord: {
        userId: userA,
        role: "super_admin",
        status: "revoked",
      },
      profileAccountStatus: "active",
    });
    assert.equal(revoked.allowed, false);

    const suspended = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: userA,
      platformAdminRecord: {
        userId: userA,
        role: "super_admin",
        status: "active",
      },
      profileAccountStatus: "suspended",
    });
    assert.equal(suspended.allowed, false);

    const valid = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: userA,
      platformAdminRecord: {
        userId: userA,
        role: "super_admin",
        status: "active",
      },
      profileAccountStatus: "active",
    });
    assert.equal(valid.allowed, true);
  });
});

describe("Workspace & User suspension validation and safety guards", () => {
  const adminA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  const wsId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  it("requires valid UUIDs, status transitions, and >= 3 char reason for workspace suspension", () => {
    const shortReason = platformWorkspaceStatusSchema.safeParse({
      workspaceId: wsId,
      nextStatus: "suspended",
      reason: "no",
    });
    assert.equal(shortReason.success, false);

    const badStatus = platformWorkspaceStatusSchema.safeParse({
      workspaceId: wsId,
      nextStatus: "deleted",
      reason: "Invalid attempt",
    });
    assert.equal(badStatus.success, false);

    const valid = platformWorkspaceStatusSchema.safeParse({
      workspaceId: wsId,
      nextStatus: "suspended",
      reason: "Billing subscription lapsed beyond grace period",
    });
    assert.equal(valid.success, true);
  });

  it("forbids self-suspension and direct suspension of active Platform Super Admins", () => {
    const selfSuspend = evaluatePlatformUserStatusChange({
      actorUserId: adminA,
      targetUserId: adminA,
      targetIsActivePlatformAdmin: true,
      nextStatus: "suspended",
      reason: "Testing self block",
    });
    assert.equal(selfSuspend.allowed, false);
    assert.match(selfSuspend.reason ?? "", /self-protection/i);

    const adminSuspend = evaluatePlatformUserStatusChange({
      actorUserId: adminA,
      targetUserId: userB,
      targetIsActivePlatformAdmin: true,
      nextStatus: "suspended",
      reason: "Suspend active super admin",
    });
    assert.equal(adminSuspend.allowed, false);
    assert.match(adminSuspend.reason ?? "", /revoke/i);

    const normalSuspend = evaluatePlatformUserStatusChange({
      actorUserId: adminA,
      targetUserId: userB,
      targetIsActivePlatformAdmin: false,
      nextStatus: "suspended",
      reason: "Abuse report verified",
    });
    assert.equal(normalSuspend.allowed, true);

    assert.equal(
      platformUserStatusSchema.safeParse({
        userId: userB,
        nextStatus: "active",
        reason: "Verification completed cleanly",
      }).success,
      true,
    );
  });
});

describe("Platform Administrator lifecycle, last-admin protection & audit trail", () => {
  const admin1 = "11111111-1111-4111-8111-111111111111";
  const admin2 = "22222222-2222-4222-8222-222222222222";

  it("validates grant/revoke schemas and strictly prevents revoking the last active Super Admin", () => {
    assert.equal(
      platformAdminGrantSchema.safeParse({
        email: "not-an-email",
        reason: "Add ops",
      }).success,
      false,
    );
    assert.equal(
      platformAdminGrantSchema.safeParse({
        email: "ops@example.com",
        reason: "Primary secondary operator onboarding",
      }).success,
      true,
    );

    // Block removing last remaining active super admin
    const lastAdmin = evaluatePlatformAdminRevocation({
      activeSuperAdminIds: [admin1],
      targetUserId: admin1,
      reason: "Stepping down",
    });
    assert.equal(lastAdmin.allowed, false);
    assert.match(lastAdmin.reason ?? "", /final active/i);

    // Allow revoking one admin when >= 2 active super admins exist
    const twoAdmins = evaluatePlatformAdminRevocation({
      activeSuperAdminIds: [admin1, admin2],
      targetUserId: admin2,
      reason: "Role rotated cleanly",
    });
    assert.equal(twoAdmins.allowed, true);

    assert.equal(
      platformAdminRevokeSchema.safeParse({
        userId: admin2,
        reason: "Offboarded operator",
      }).success,
      true,
    );
  });

  it("redacts financial fields and credentials from platform audit metadata", () => {
    const clean = sanitizePlatformAuditMetadata({
      previous_status: "active",
      next_status: "suspended",
      amount: 50000,
      balance: 120000,
      password: "secret",
      access_token: "jwt-123",
      r2_object_key: "workspaces/1/doc.pdf",
      transactions: [{ id: "1" }],
      upi_id: "vendor@upi",
    });
    assert.deepEqual(clean, {
      previous_status: "active",
      next_status: "suspended",
    });
    assert.equal(
      PLATFORM_AUDIT_ACTION_LABELS["workspace.suspended"],
      "Suspended Workspace",
    );
  });

  it("verifies migration 016 locks down bootstrap/RPCs and API route checks platform privileges", () => {
    const migrationSql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261128000016_platform_super_admin.sql",
      ),
      "utf8",
    );
    const healthRoute = fs.readFileSync(
      path.resolve("src/app/api/super-admin/health/route.ts"),
      "utf8",
    );

    assert.match(migrationSql, /grant select on public\.platform_admins to authenticated/i);
    assert.match(migrationSql, /grant select on public\.platform_audit_logs to authenticated/i);
    assert.match(migrationSql, /revoke all on function public\.bootstrap_first_platform_admin\(uuid, text\) from public, anon, authenticated/i);
    assert.match(migrationSql, /grant execute on function public\.bootstrap_first_platform_admin\(uuid, text\) to service_role/i);
    assert.match(migrationSql, /Cannot revoke or remove the last active Platform Super Admin/i);
    assert.doesNotMatch(migrationSql, /friend_role/i);

    assert.match(healthRoute, /requirePlatformSuperAdminMutation\("api"\)/);
    assert.match(healthRoute, /auth\.status/);
  });
});

describe("P1 System Health Authorization Order & Recurring Backlog Accuracy", () => {
  it("does not invoke storage or DB health probes when caller is unauthorized", async () => {
    let probeInvoked = false;
    const result = await executeAuthorizedPlatformHealthCheck({
      authorize: async () => ({
        authorized: false,
        schemaPending: false,
        reason: "Platform Super Admin access required.",
      }),
      loadAuthorizedSnapshot: async () => {
        probeInvoked = true;
        throw new Error("Should never execute for unauthorized caller");
      },
    });

    assert.equal(probeInvoked, false);
    assert.equal(result.schemaPending, false);
    assert.equal(result.errorMessage, "Platform Super Admin access required.");
    assert.equal(result.health.dbConnected, false);
    assert.equal(result.health.storageConfigured, false);
    assert.equal(result.health.storageBucketId, null);
    assert.equal(result.health.cronSecretConfigured, false);
    assert.equal(result.health.serviceRoleConfigured, false);
    assert.equal(result.health.nodeVersion, "");
  });

  it("fails closed without invoking storage probes when authorization throws", async () => {
    let probeInvoked = false;
    const result = await executeAuthorizedPlatformHealthCheck({
      authorize: async () => {
        throw new Error("DB connection error");
      },
      loadAuthorizedSnapshot: async () => {
        probeInvoked = true;
        return {
          schemaPending: false,
          health: createRedactedPlatformSystemHealthSnapshot(),
        };
      },
    });

    assert.equal(probeInvoked, false);
    assert.equal(result.errorMessage, "Platform authorization verification failed.");
    assert.equal(result.health.storageConfigured, false);
    assert.equal(result.health.dbConnected, false);
  });

  it("executes storage & DB health snapshot when caller is authorized Super Admin", async () => {
    let probeInvoked = false;
    const result = await executeAuthorizedPlatformHealthCheck({
      authorize: async () => ({
        authorized: true,
        schemaPending: false,
      }),
      loadAuthorizedSnapshot: async () => {
        probeInvoked = true;
        return {
          schemaPending: false,
          health: {
            ...createRedactedPlatformSystemHealthSnapshot("2026-11-28T17:40:00.000Z"),
            dbConnected: true,
            storageConfigured: true,
            storageBucketId: "business-erp-vault",
            recurringDueBacklog: 3,
          },
        };
      },
    });

    assert.equal(probeInvoked, true);
    assert.equal(result.health.dbConnected, true);
    assert.equal(result.health.storageConfigured, true);
    assert.equal(result.health.storageBucketId, "business-erp-vault");
    assert.equal(result.health.recurringDueBacklog, 3);
  });

  it("verifies super-admin-queries.ts gates health checks through executeAuthorizedPlatformHealthCheck", () => {
    const queriesSrc = fs.readFileSync(
      path.resolve("src/lib/data/super-admin-queries.ts"),
      "utf8",
    );
    assert.match(queriesSrc, /executeAuthorizedPlatformHealthCheck/);
    const authIdx = queriesSrc.indexOf("return executeAuthorizedPlatformHealthCheck(");
    const verifyIdx = queriesSrc.indexOf("verifyActiveStorageHealth(");
    assert.ok(authIdx !== -1 && verifyIdx !== -1 && authIdx < verifyIdx);
  });

  it("verifies migration 20261128175333 excludes suspended workspaces from recurring_due_backlog", () => {
    const sqlPath = path.resolve(
      "supabase/migrations/20261128175333_exclude_suspended_workspaces_from_health_backlog.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    assert.match(sql, /create or replace function public\.platform_get_system_health\(\)/i);
    assert.match(sql, /returns jsonb/i);
    assert.match(sql, /security definer/i);
    assert.match(sql, /set search_path = ''/i);
    assert.match(sql, /join public\.workspaces w on w\.id = rs\.workspace_id/i);
    assert.match(sql, /rs\.status = 'active'/i);
    assert.match(sql, /rs\.execution_mode = 'auto'/i);
    assert.match(sql, /rs\.next_run_date <= \(now\(\) at time zone 'Asia\/Kolkata'\)::date/i);
    assert.match(sql, /w\.status = 'active'/i);
    assert.match(sql, /revoke all on function public\.platform_get_system_health\(\) from public, anon;/i);
    assert.match(sql, /grant execute on function public\.platform_get_system_health\(\) to authenticated;/i);
  });
});
