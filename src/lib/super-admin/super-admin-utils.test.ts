import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createEmptySuperAdminSectionErrors,
  createLatestRequestGuard,
  createRedactedPlatformSystemHealthSnapshot,
  evaluatePlatformAdminRevocation,
  evaluatePlatformSuperAdminAccess,
  evaluatePlatformUserStatusChange,
  executeAuthorizedPlatformHealthCheck,
  formatPlatformStorageBytes,
  normalizePlatformPagination,
  PLATFORM_AUDIT_ACTION_LABELS,
  reconcileActivePlatformAdminCount,
  sanitizePlatformAuditMetadata,
  sanitizePlatformSearchTerm,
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

describe("P2 Server-Side Pagination, Storage Usage, Workspace Members & Error Boundary", () => {
  it("normalizes and clamps invalid, negative, and oversized page/pageSize inputs", () => {
    assert.deepEqual(normalizePlatformPagination({ page: 1, pageSize: 25 }), {
      page: 1,
      pageSize: 25,
    });
    assert.deepEqual(normalizePlatformPagination({ page: -4, pageSize: 9999 }), {
      page: 1,
      pageSize: 100,
    });
    assert.deepEqual(
      normalizePlatformPagination({ page: "abc", pageSize: "0" }),
      { page: 1, pageSize: 25 },
    );
    assert.deepEqual(normalizePlatformPagination({ page: "3", pageSize: "50" }), {
      page: 3,
      pageSize: 50,
    });
  });

  it("sanitizes search terms and formats storage bytes cleanly including unavailable states", () => {
    assert.equal(sanitizePlatformSearchTerm("   "), null);
    assert.equal(sanitizePlatformSearchTerm(null), null);
    assert.equal(sanitizePlatformSearchTerm("  Acme Corp  "), "Acme Corp");
    assert.equal(sanitizePlatformSearchTerm("x".repeat(120))?.length, 80);

    assert.equal(formatPlatformStorageBytes(null), "Unavailable");
    assert.equal(formatPlatformStorageBytes(-1), "Unavailable");
    assert.equal(formatPlatformStorageBytes(0), "0 B");
    assert.equal(formatPlatformStorageBytes(512), "512 B");
    assert.equal(formatPlatformStorageBytes(2048), "2.0 KB");
    assert.equal(formatPlatformStorageBytes(5 * 1024 * 1024), "5.00 MB");
    assert.equal(formatPlatformStorageBytes(2 * 1024 * 1024 * 1024), "2.00 GB");
  });

  it("verifies migration 20261129175119 enforces Super Admin auth, deterministic sorting, deleted exclusion & member isolation", () => {
    const sqlPath = path.resolve(
      "supabase/migrations/20261129175119_platform_super_admin_p2_controls.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    // All 4 paginated RPCs exist and check private.is_platform_super_admin()
    assert.match(sql, /create or replace function public\.platform_list_workspaces_page/i);
    assert.match(sql, /create or replace function public\.platform_list_users_page/i);
    assert.match(sql, /create or replace function public\.platform_list_workspace_members/i);
    assert.match(sql, /create or replace function public\.platform_list_audit_logs_page/i);

    const adminChecks = sql.match(/if not private\.is_platform_super_admin\(\)/gi) ?? [];
    assert.equal(adminChecks.length, 4);

    // Storage aggregation excludes deleted documents and exposes zero object keys/filenames
    assert.match(sql, /dm\.deleted_at is null/i);
    assert.match(sql, /coalesce\(sum\(dm\.file_size_bytes\), 0\)::bigint/i);
    assert.doesNotMatch(sql, /r2_object_key/i);
    assert.doesNotMatch(sql, /file_name/i);

    // Deterministic tie-breaker ordering and workspace isolation on members
    assert.match(sql, /order by w\.created_at desc, w\.id desc/i);
    assert.match(sql, /order by u\.created_at desc, u\.id desc/i);
    assert.match(sql, /order by l\.created_at desc, l\.id desc/i);
    assert.match(sql, /where wm\.workspace_id = p_workspace_id/i);

    // Grants locked down to authenticated only
    assert.match(sql, /revoke all on function public\.platform_list_workspaces_page/i);
    assert.match(sql, /grant execute on function public\.platform_list_workspaces_page.*to authenticated/i);
    assert.match(sql, /revoke all on function public\.platform_list_workspace_members/i);
    assert.match(sql, /grant execute on function public\.platform_list_workspace_members.*to authenticated/i);
  });

  it("verifies directory API route and Super Admin error boundary enforce security and safe recovery", () => {
    const dirRoute = fs.readFileSync(
      path.resolve("src/app/api/super-admin/directory/route.ts"),
      "utf8",
    );
    assert.match(dirRoute, /requirePlatformSuperAdminMutation\("api"\)/);
    assert.match(dirRoute, /private, no-store, max-age=0/);
    assert.match(dirRoute, /uuidSchema\.safeParse/);

    const errorBoundary = fs.readFileSync(
      path.resolve("src/app/super-admin/error.tsx"),
      "utf8",
    );
    assert.match(errorBoundary, /"use client"/);
    assert.match(errorBoundary, /onClick=\{reset\}/);
    assert.doesNotMatch(errorBoundary, /error\.stack/);
    assert.doesNotMatch(errorBoundary, /error\.message/);
  });

  it("prevents stale member modal responses from overwriting newer workspace selections or closed modals", () => {
    const guard = createLatestRequestGuard();
    const reqWsA = guard.next();
    assert.equal(guard.isCurrent(reqWsA), true);

    // Switching to Workspace B invalidates Workspace A's in-flight request
    const reqWsB = guard.next();
    assert.equal(guard.isCurrent(reqWsA), false);
    assert.equal(guard.isCurrent(reqWsB), true);

    // Closing the modal invalidates Workspace B's in-flight request too
    guard.invalidate();
    assert.equal(guard.isCurrent(reqWsB), false);

    // Verify dashboard wires AbortController, request guard & Active Storage label
    const dashboardSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-dashboard.tsx"),
      "utf8",
    );
    assert.match(dashboardSrc, /createLatestRequestGuard/);
    assert.match(dashboardSrc, /new AbortController\(\)/);
    assert.match(dashboardSrc, /AbortError/);
    assert.match(dashboardSrc, /cancelWorkspaceMembersRequests/);
    assert.match(dashboardSrc, /Active Storage/);
  });

  it("verifies Release 3.1 SQL corrections for missing profiles, bigint v_offset, huge page clamping, and literal ILIKE escaping", () => {
    const baseSql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261129175119_platform_super_admin_p2_controls.sql",
      ),
      "utf8",
    );
    const fixSql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261129175130_platform_super_admin_p2_sql_corrections.sql",
      ),
      "utf8",
    );

    // 1. Missing profiles are never classified as active and are excluded from Active filter
    assert.match(
      fixSql,
      /when p\.id is null then 'missing_profile'[\s\S]*?end as account_status/i,
    );
    const missingProfileMatches =
      fixSql.match(/when p\.id is null then 'missing_profile'/gi) ?? [];
    assert.equal(missingProfileMatches.length, 2);

    const activeFilterMatches =
      fixSql.match(
        /v_filter = 'active' and p\.id is not null and p\.account_status = 'active'/gi,
      ) ?? [];
    assert.equal(activeFilterMatches.length, 2);
    assert.doesNotMatch(fixSql, /coalesce\(p\.account_status,\s*'active'\)/i);

    // 2. All 4 pagination RPCs use bigint v_offset and bigint multiplication
    const bigintOffsetDecls = fixSql.match(/v_offset bigint;/gi) ?? [];
    assert.equal(bigintOffsetDecls.length, 4);
    const bigintMults =
      fixSql.match(
        /v_offset := \(\(v_page::bigint - 1\) \* v_page_size::bigint\);/gi,
      ) ?? [];
    assert.equal(bigintMults.length, 4);

    // Huge page parameters are clamped to PostgreSQL int4 max while preserving valid huge int4 pages
    assert.deepEqual(
      normalizePlatformPagination({ page: 2147483647, pageSize: 100 }),
      { page: 2147483647, pageSize: 100 },
    );
    assert.deepEqual(
      normalizePlatformPagination({ page: 9999999999, pageSize: 100 }),
      { page: 2147483647, pageSize: 100 },
    );

    // 3. Literal %, _, and \ search terms are preserved by sanitizer and escaped under standard_conforming_strings=on
    assert.equal(
      sanitizePlatformSearchTerm("  100%_test\\path  "),
      "100%_test\\path",
    );
    assert.ok(
      baseSql.includes(
        "select replace(replace(replace(coalesce(raw_text, ''), '\\', '\\\\'), '%', '\\%'), '_', '\\_');",
      ),
    );
    const escapeClauses = fixSql.match(/ilike v_pattern escape '\\'/gi) ?? [];
    assert.equal(escapeClauses.length, 22);

    // Query mapper preserves missing_profile instead of coercing to active
    const queriesSrc = fs.readFileSync(
      path.resolve("src/lib/data/super-admin-queries.ts"),
      "utf8",
    );
    assert.match(queriesSrc, /normalizeUserAccountStatus/);
    assert.match(queriesSrc, /return "missing_profile"/);
  });

  it("verifies platform_list_admins() ::text cast migration, per-section error isolation, retry states & single sidebar nav", () => {
    const adminFixSql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130043151_fix_platform_list_admins_email_text_cast.sql",
      ),
      "utf8",
    );

    // Replaces ONLY platform_list_admins(), not unused legacy platform_list_workspaces/users
    assert.match(adminFixSql, /create or replace function public\.platform_list_admins\(\)/i);
    assert.doesNotMatch(adminFixSql, /platform_list_workspaces\(\)/i);
    assert.doesNotMatch(adminFixSql, /platform_list_users\(\)/i);

    // Explicit ::text cast on coalesce(u.email, ''), preserving security & grants
    assert.match(adminFixSql, /coalesce\(u\.email,\s*''\)::text as email/i);
    assert.match(adminFixSql, /security definer/i);
    assert.match(adminFixSql, /set search_path = ''/i);
    assert.match(adminFixSql, /if not private\.is_platform_super_admin\(\)/i);
    assert.match(adminFixSql, /revoke all on function public\.platform_list_admins\(\) from public, anon;/i);
    assert.match(adminFixSql, /grant execute on function public\.platform_list_admins\(\) to authenticated;/i);

    // Reconciles active admin count from verified platform_admins records
    const emptyErrors = createEmptySuperAdminSectionErrors();
    assert.equal(emptyErrors.admins, null);
    assert.equal(
      reconcileActivePlatformAdminCount({
        metricsCount: 0,
        admins: [
          {
            userId: "u1",
            email: "a@example.com",
            fullName: "Admin 1",
            role: "super_admin",
            status: "active",
            grantReason: "Bootstrap",
            revokeReason: null,
            grantedByName: "Bootstrap",
            revokedAt: null,
            createdAt: "2026-11-28T00:00:00Z",
          },
          {
            userId: "u2",
            email: "b@example.com",
            fullName: "Admin 2",
            role: "super_admin",
            status: "revoked",
            grantReason: "Ops",
            revokeReason: "Rotated",
            grantedByName: "Admin 1",
            revokedAt: "2026-11-29T00:00:00Z",
            createdAt: "2026-11-28T00:00:00Z",
          },
        ],
        adminsError: null,
      }),
      1,
    );
    assert.equal(
      reconcileActivePlatformAdminCount({
        metricsCount: 2,
        admins: [],
        adminsError: "structure of query does not match function result type",
      }),
      2,
    );

    // Per-section error isolation in queries (no global anyErr wipeout)
    const queriesSrc = fs.readFileSync(
      path.resolve("src/lib/data/super-admin-queries.ts"),
      "utf8",
    );
    assert.doesNotMatch(queriesSrc, /\bconst anyErr\b/);
    assert.match(queriesSrc, /sectionErrors:\s*SuperAdminSectionErrors/);

    // Dashboard uses SectionErrorBanner + Retry, shows Unavailable on failed metrics, and removes duplicate horizontal nav
    const dashboardSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-dashboard.tsx"),
      "utf8",
    );
    assert.match(dashboardSrc, /function SectionErrorBanner/);
    assert.match(dashboardSrc, /onRetry/);
    assert.match(dashboardSrc, /Unavailable/);
    assert.doesNotMatch(dashboardSrc, /Quick Section Links/);

    // Super Admin layout enforces server-side auth
    const layoutSrc = fs.readFileSync(
      path.resolve("src/app/super-admin/layout.tsx"),
      "utf8",
    );
    assert.match(layoutSrc, /requirePlatformSuperAdminPageContext/);
  });
});
