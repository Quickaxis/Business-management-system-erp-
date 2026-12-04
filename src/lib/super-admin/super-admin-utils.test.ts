import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  applyFailClosedAuthBan,
  createEmptySuperAdminSectionErrors,
  createLatestRequestGuard,
  createRedactedPlatformSystemHealthSnapshot,
  evaluatePlatformAdminRevocation,
  evaluatePlatformSuperAdminAccess,
  evaluatePlatformUserStatusChange,
  evaluateServiceRoleKeyStatus,
  evaluateSupportModeMutationAllowed,
  executeAuthorizedPlatformHealthCheck,
  findWorkspaceMemberByEmail,
  formatPlatformStorageBytes,
  normalizePlatformPagination,
  parseWorkspaceMembersRpcPayload,
  PLATFORM_AUDIT_ACTION_LABELS,
  reconcileActivePlatformAdminCount,
  resolvePlatformSupportContext,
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
        "supabase/migrations/20261130043853_fix_platform_list_admins_email_text_cast.sql",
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

  it("enforces server-side Super Admin support context isolation, global switcher gating & Back to Platform Control", () => {
    const WS_OWN = "11111111-1111-4111-8111-111111111111";
    const WS_CUSTOMER = "22222222-2222-4222-8222-222222222222";

    // Regular customer cannot forge support mode
    assert.deepEqual(
      resolvePlatformSupportContext({
        isPlatformSuperAdmin: false,
        supportWorkspaceId: WS_CUSTOMER,
        userWorkspaceIds: [WS_OWN],
      }),
      {
        isSupportMode: false,
        supportWorkspaceId: null,
        supportModeReadOnly: false,
      },
    );

    // Super Admin entering a third-party customer workspace defaults to read-only support mode
    assert.deepEqual(
      resolvePlatformSupportContext({
        isPlatformSuperAdmin: true,
        supportWorkspaceId: WS_CUSTOMER,
        userWorkspaceIds: [WS_OWN],
      }),
      {
        isSupportMode: true,
        supportWorkspaceId: WS_CUSTOMER,
        supportModeReadOnly: true,
      },
    );

    // Super Admin entering their own workspace retains member access
    assert.deepEqual(
      resolvePlatformSupportContext({
        isPlatformSuperAdmin: true,
        supportWorkspaceId: WS_OWN,
        userWorkspaceIds: [WS_OWN],
      }),
      {
        isSupportMode: true,
        supportWorkspaceId: WS_OWN,
        supportModeReadOnly: false,
      },
    );

    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    assert.match(actionsSrc, /enterPlatformSupportWorkspaceAction/);
    assert.match(actionsSrc, /exitPlatformSupportWorkspaceAction/);
    assert.match(actionsSrc, /httpOnly:\s*true/);

    const switcherSrc = fs.readFileSync(
      path.resolve("src/components/layout/workspace-switcher.tsx"),
      "utf8",
    );
    assert.match(switcherSrc, /Search workspaces\.\.\./);
    assert.match(switcherSrc, /Platform Control/);
    assert.match(switcherSrc, /All Customer Workspaces/);

    const appShellSrc = fs.readFileSync(
      path.resolve("src/components/layout/app-shell.tsx"),
      "utf8",
    );
    assert.match(appShellSrc, /Platform Support Context/);
    assert.match(appShellSrc, /Back to Platform Control/);

    // Read-only support mode blocks all tenant mutations across Server Actions and mutating APIs
    const blocked = evaluateSupportModeMutationAllowed({
      isSupportMode: true,
      supportModeReadOnly: true,
    });
    assert.equal(blocked.allowed, false);
    assert.match(blocked.reason ?? "", /Read-only Platform Support Mode/i);

    assert.equal(
      evaluateSupportModeMutationAllowed({
        isSupportMode: true,
        supportModeReadOnly: false,
      }).allowed,
      true,
    );
    assert.equal(
      evaluateSupportModeMutationAllowed({
        isSupportMode: false,
        supportModeReadOnly: false,
      }).allowed,
      true,
    );

    const businessActionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/business-actions.ts"),
      "utf8",
    );
    assert.match(businessActionsSrc, /assertWritableSupportContext/);
    assert.match(businessActionsSrc, /checkWritableSupportContext/);

    const workspaceActionsSrc = fs.readFileSync(
      path.resolve("src/lib/workspace/actions.ts"),
      "utf8",
    );
    assert.equal(
      (workspaceActionsSrc.match(/checkWritableSupportContext/g) ?? []).length,
      4,
    );

    for (const rel of [
      "src/app/api/documents/upload/route.ts",
      "src/app/api/documents/upload-url/route.ts",
      "src/app/api/documents/complete/route.ts",
    ]) {
      const routeSrc = fs.readFileSync(path.resolve(rel), "utf8");
      assert.match(routeSrc, /checkWritableSupportContext/);
      assert.match(routeSrc, /status:\s*403/);
    }
  });

  it("enforces Phase 2 database-backed full-admin support session invariants, header isolation, exceptions & storage scoping", () => {
    const p2Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130053253_platform_full_admin_support_sessions.sql",
      ),
      "utf8",
    );

    // Phase 2A: private table stores only token_hash, never raw token; revoked from public/anon/authenticated
    assert.match(p2Sql, /create table if not exists private\.platform_support_sessions/i);
    assert.match(p2Sql, /token_hash text not null unique/i);
    assert.match(p2Sql, /revoke all on table private\.platform_support_sessions from public, anon, authenticated;/i);
    assert.match(p2Sql, /extensions\.gen_random_bytes\(32\)/i);
    assert.match(p2Sql, /extensions\.digest\(/i);

    // Phase 2B: private.is_platform_support_session_for_workspace checks all 8 invariants
    assert.match(p2Sql, /create or replace function private\.is_platform_support_session_for_workspace\(target_workspace_id uuid\)/i);
    assert.match(p2Sql, /private\.is_platform_super_admin\(\)/i);
    assert.match(p2Sql, /x-platform-support-token/i);
    assert.match(p2Sql, /s\.workspace_id = target_workspace_id/i);
    assert.match(p2Sql, /s\.admin_user_id = auth\.uid\(\)/i);
    assert.match(p2Sql, /s\.revoked_at is null/i);
    assert.match(p2Sql, /s\.expires_at > (?:now|clock_timestamp)\(\)/i);
    assert.match(p2Sql, /w\.status = 'active'/i);

    // Phase 2C: All 9 exceptions preserved (no direct CRUD on workspace_members, audit_logs, approval_decisions, etc.)
    assert.match(p2Sql, /create policy "workspace_members_select_support_session"\s+on public\.workspace_members\s+for select/i);
    assert.match(p2Sql, /create or replace function public\.platform_support_manage_workspace_member/i);
    assert.match(p2Sql, /create policy "audit_logs_select_support_session"\s+on public\.audit_logs\s+for select/i);
    assert.match(p2Sql, /create policy "approval_requests_select_support_session"\s+on public\.approval_requests\s+for select/i);
    assert.match(p2Sql, /create policy "approval_decisions_select_support_session"\s+on public\.approval_decisions\s+for select/i);
    assert.match(p2Sql, /create policy "recurring_transaction_occurrences_select_support_session"\s+on public\.recurring_transaction_occurrences\s+for select/i);
    assert.match(p2Sql, /create policy "workspaces_select_support_session"\s+on public\.workspaces\s+for select/i);
    assert.match(p2Sql, /create policy "profiles_select_support_workspace"\s+on public\.profiles\s+for select/i);
    assert.doesNotMatch(p2Sql, /on public\.r2_cleanup_queue/i);
    assert.doesNotMatch(p2Sql, /create policy[\s\S]{0,80}on public\.platform_admins/i);

    // Phase 2F: Persistent platform audit events logged
    for (const action of [
      "support_session_started",
      "support_workspace_switched",
      "support_session_ended",
      "support_session_revoked",
      "support_member_updated",
    ]) {
      assert.ok(p2Sql.includes(`'${action}'`), `Missing audit action ${action}`);
    }

    // Server-side Supabase clients attach x-platform-support-token; browser client never does
    const serverSrc = fs.readFileSync(path.resolve("src/lib/supabase/server.ts"), "utf8");
    const actionSrc = fs.readFileSync(path.resolve("src/lib/supabase/action.ts"), "utf8");
    const browserSrc = fs.readFileSync(path.resolve("src/lib/supabase/client.ts"), "utf8");
    assert.match(serverSrc, /SUPPORT_TOKEN_HEADER_NAME/);
    assert.match(actionSrc, /SUPPORT_TOKEN_HEADER_NAME/);
    assert.doesNotMatch(browserSrc, /SUPPORT_TOKEN/);

    // Phase 2E: Storage helper verifies support session and object path before service-role fallback
    const storageSrc = fs.readFileSync(path.resolve("src/lib/storage/service.ts"), "utf8");
    assert.match(storageSrc, /resolveSupabaseStorageClientForObjectKey/);
    assert.match(storageSrc, /platform_verify_active_support_session/);
    assert.match(storageSrc, /isValidWorkspaceObjectKey/);

    // Phase 2G: AppShell displays FULL ADMIN ACCESS with real admin identity
    const appShellSrc = fs.readFileSync(path.resolve("src/components/layout/app-shell.tsx"), "utf8");
    assert.match(appShellSrc, /FULL ADMIN ACCESS/);
    assert.match(appShellSrc, /user\.fullName/);
  });

  it("verifies Phase 2 security corrections: exact 29-table schema, 30m/10m expiry, member delete/invite, audit provenance & integrity triggers", () => {
    const p2Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130053253_platform_full_admin_support_sessions.sql",
      ),
      "utf8",
    );

    // 1. No nonexistent tables
    assert.doesNotMatch(p2Sql, /workspace_custom_categories/i);
    assert.doesNotMatch(p2Sql, /'upi_accounts'/i);

    // 2. Complete tenant table coverage (person_upi_accounts, project_person_links, lead_activities)
    assert.match(p2Sql, /'person_upi_accounts'/i);
    assert.match(p2Sql, /'project_person_links'/i);
    assert.match(p2Sql, /on public\.lead_activities/i);

    // 3. workspace_members: no updated_at, valid status ('active', 'invited', 'suspended'), explicit DELETE + invite RPCs, last-owner & platform-admin guards
    assert.doesNotMatch(p2Sql, /set[\s\S]*?updated_at\s*=/i);
    assert.match(p2Sql, /p_status not in \('active', 'invited', 'suspended'\)/i);
    assert.doesNotMatch(p2Sql, /p_status not in \('active', 'suspended', 'removed'\)/i);
    assert.match(p2Sql, /delete from public\.workspace_members/i);
    assert.match(p2Sql, /Cannot demote or suspend the last active workspace owner/i);
    assert.match(p2Sql, /Cannot remove the last active workspace owner/i);
    assert.match(p2Sql, /Cannot alter another active Platform Super Admin membership here/i);
    assert.match(p2Sql, /create or replace function public\.platform_support_invite_workspace_member/i);

    // 4. 30m absolute expiry, 10m idle expiry, rate-limited refresh, immediate admin revocation, concurrency-safe single active session
    assert.match(p2Sql, /interval '30 minutes'/i);
    assert.doesNotMatch(p2Sql, /interval '4 hours'/i);
    assert.match(p2Sql, /last_activity_at > (?:now|clock_timestamp)\(\) - interval '10 minutes'/i);
    assert.match(p2Sql, /last_activity_at <= now\(\) - interval '60 seconds'/i);
    assert.match(p2Sql, /platform_support_sessions_one_active_per_admin_uidx/i);
    assert.match(p2Sql, /pg_advisory_xact_lock/i);

    // 5. Audit provenance trigger & recycle-bin/soft-delete integrity triggers
    assert.match(p2Sql, /create trigger audit_logs_attach_support_provenance/i);
    assert.match(p2Sql, /'support_session_id',\s*v_session_id/i);
    assert.match(p2Sql, /create or replace function private\.guard_soft_delete_transition/i);
    assert.match(p2Sql, /create or replace function private\.guard_permanent_delete_from_recycle_bin/i);

    // 6. Server actions match 30m cookie, member removal, and Auth invitation
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    assert.match(actionsSrc, /maxAge:\s*60\s*\*\s*30/);
    assert.match(actionsSrc, /removeWorkspaceMemberInSupportAction/);
    assert.match(actionsSrc, /inviteWorkspaceMemberInSupportAction/);
    assert.match(actionsSrc, /inviteUserByEmail/);
  });

  it("enforces the 5 additional Phase 2 hardening controls (permanent revocation, owner xact lock, tamper-proof audit, immutable attribution, explicit invite handling)", () => {
    const p2Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130053253_platform_full_admin_support_sessions.sql",
      ),
      "utf8",
    );

    // 1. Permanent session revocation triggers on platform_admins, profiles, and workspaces
    assert.match(p2Sql, /create or replace function private\.revoke_support_sessions_on_admin_change/i);
    assert.match(p2Sql, /create or replace function private\.revoke_support_sessions_on_workspace_change/i);
    assert.match(p2Sql, /create trigger platform_admins_revoke_support_sessions[\s\S]*after update or delete on public\.platform_admins/i);
    assert.match(p2Sql, /create trigger profiles_revoke_support_sessions[\s\S]*after update or delete on public\.profiles/i);
    assert.match(p2Sql, /create trigger workspaces_revoke_support_sessions[\s\S]*after update or delete on public\.workspaces/i);
    assert.match(p2Sql, /where workspace_id = p_workspace_id[\s\S]*set revoked_at = now\(\)/i);

    // 2. Concurrency-safe workspace-level advisory lock across manage, remove, and invite RPCs
    const lockMatches = p2Sql.match(
      /pg_advisory_xact_lock\(hashtext\('workspace_members:' \|\| p_workspace_id::text\)\)/gi,
    );
    assert.equal(lockMatches?.length, 3);

    // 3. Tamper-resistant audit_logs attribution: always force auth.uid() and strip spoofed provenance keys
    assert.match(p2Sql, /new\.actor_user_id := auth\.uid\(\);/i);
    assert.doesNotMatch(p2Sql, /new\.actor_user_id := coalesce\(new\.actor_user_id, auth\.uid\(\)\)/i);
    assert.match(p2Sql, /- 'support_mode' - 'support_session_id' - 'support_admin_user_id'/i);

    // 4. Immutable attribution fields during support sessions across all 12 tables
    assert.match(p2Sql, /create or replace function private\.guard_immutable_attribution_columns/i);
    assert.match(p2Sql, /actor_user_id cannot be modified during a support session/i);
    assert.match(p2Sql, /uploaded_by cannot be modified during a support session/i);
    assert.match(p2Sql, /created_by cannot be modified during a support session/i);
    for (const tbl of [
      "people",
      "person_workspace_links",
      "projects",
      "payment_obligations",
      "transactions",
      "leads",
      "tasks",
      "notes",
      "recurring_schedules",
      "budgets",
      "lead_activities",
      "document_metadata",
    ]) {
      assert.match(p2Sql, new RegExp(`'${tbl}'`, "i"));
    }

    // 5. Explicit existing-membership checks in SQL RPC and Server Action (no silent ON CONFLICT DO NOTHING)
    assert.doesNotMatch(p2Sql, /on conflict \(workspace_id, user_id\) do nothing/i);
    assert.match(p2Sql, /User is already an active member of this workspace/i);
    assert.match(p2Sql, /User already has a pending invitation in this workspace/i);
    assert.match(p2Sql, /User membership is currently suspended; reactivate via member management instead of inviting/i);

    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    assert.match(actionsSrc, /platform_list_workspace_members/);
    const removeMemberFnMatch = actionsSrc.match(
      /export async function removeWorkspaceMemberAction[\s\S]*?(?=\nexport async function |\n*$)/,
    );
    assert.ok(removeMemberFnMatch, "removeWorkspaceMemberAction must exist");
    assert.doesNotMatch(removeMemberFnMatch[0], /deleteUser\(/);
  });

  it("enforces final Option C security hardening across locking, post-lock revalidation, invitation delivery, exit reporting, and 29-table classification", () => {
    const p2Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130053253_platform_full_admin_support_sessions.sql",
      ),
      "utf8",
    );
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );

    // 1 & 2. Concurrent support-session start vs admin revocation, profile suspension, or workspace suspension
    assert.match(
      p2Sql,
      /from public\.platform_admins pa[\s\S]*where pa\.user_id = (?:auth\.uid\(\)|p_admin_user_id)[\s\S]*for update/i,
    );
    assert.match(
      p2Sql,
      /from public\.profiles pr[\s\S]*where pr\.id = (?:auth\.uid\(\)|p_admin_user_id)[\s\S]*for update/i,
    );
    assert.match(
      p2Sql,
      /from public\.workspaces w[\s\S]*where w\.id = p_workspace_id[\s\S]*for update/i,
    );
    assert.match(
      p2Sql,
      /Revalidate Super Admin eligibility and workspace status AFTER acquiring locks/i,
    );

    // 3 & 4. Session expiry while waiting for membership advisory lock + concurrent last-owner protection
    assert.match(p2Sql, /s\.expires_at > clock_timestamp\(\)/i);
    assert.match(p2Sql, /s\.last_activity_at > clock_timestamp\(\) - interval '10 minutes'/i);
    const postLockRevalidations = p2Sql.match(
      /Support session expired or authorization revoked while awaiting workspace lock/gi,
    );
    assert.equal(postLockRevalidations?.length, 3);
    assert.match(p2Sql, /Cannot demote or suspend the last active workspace owner/i);
    assert.match(p2Sql, /Cannot remove the last active workspace owner/i);

    // 5, 6, 7 & 8. Reliable, paginated, retryable invitation delivery after DB membership commit
    assert.match(actionsSrc, /while\s*\(true\)/);
    assert.match(actionsSrc, /listUsers\(\{\s*page,\s*perPage\s*\}\)/);
    assert.match(actionsSrc, /if\s*\(listRes\.error\)/);
    assert.match(actionsSrc, /createUser\(\{\s*email:\s*normalizedEmail,\s*email_confirm:\s*false/);
    assert.match(actionsSrc, /signInWithOtp\(\{\s*email:\s*normalizedEmail,\s*options:\s*\{\s*shouldCreateUser:\s*false\s*\}/);
    assert.match(actionsSrc, /if\s*\(notificationError\)/);
    assert.match(actionsSrc, /platform_begin_invitation_delivery/);
    assert.match(actionsSrc, /resend:\s*z\.boolean\(\)\.optional\(\)/);
    assert.match(actionsSrc, /isExistingInvitedResend/);
    assert.match(actionsSrc, /deliveryKind === "sign_in_link"/);
    assert.match(actionsSrc, /attemptedAt,/);
    assert.match(actionsSrc, /providerAcceptedAt,/);

    // Verify DB membership RPC runs BEFORE sending Auth invitation/OTP email
    const rpcPos = actionsSrc.indexOf('"platform_support_invite_workspace_member"');
    const notifyPos = actionsSrc.indexOf("inviteUserByEmail(normalizedEmail)");
    assert.ok(rpcPos > 0 && notifyPos > rpcPos);

    // 9. Exit reporting inspects RPC error and revoked boolean without clearing cookies on error
    assert.match(actionsSrc, /const\s*\{\s*data,\s*error\s*\}\s*=\s*await auth\.supabase\.rpc\(\s*"platform_end_support_session"/);
    assert.match(actionsSrc, /if\s*\(error\)\s*\{[\s\S]{0,180}return\s*\{\s*status:\s*"error"/);
    assert.match(actionsSrc, /const revoked = \(data as \{ revoked\?: boolean \} \| null\)\?\.revoked === true;/);
    assert.match(actionsSrc, /data:\s*\{\s*revoked:\s*false\s*\}/);
    assert.match(actionsSrc, /data:\s*\{\s*revoked:\s*true\s*\}/);

    // Documentation: 17 + 2 + 7 + 3 = 29 production tables
    assert.match(p2Sql, /--   Full support CRUD \(17\):/);
    assert.match(p2Sql, /--   Scoped SELECT \+ UPDATE \(2\):/);
    assert.match(p2Sql, /--   Read-only support SELECT \(7\):/);
    assert.match(p2Sql, /--   No support access \(3\):/);
  });

  it("enforces authenticated invitation acceptance, persistent DB delivery tracking, and all 15 security invariants", () => {
    const p3Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130070000_workspace_invitation_acceptance_and_delivery_tracking.sql",
      ),
      "utf8",
    );
    const inviteActionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/invitation-actions.ts"),
      "utf8",
    );
    const superAdminActionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    const confirmRouteSrc = fs.readFileSync(
      path.resolve("src/app/auth/confirm/route.ts"),
      "utf8",
    );
    const callbackRouteSrc = fs.readFileSync(
      path.resolve("src/app/auth/callback/route.ts"),
      "utf8",
    );
    const invitePageSrc = fs.readFileSync(
      path.resolve("src/components/invitations/pending-invitations-view.tsx"),
      "utf8",
    );
    const dashboardSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-dashboard.tsx"),
      "utf8",
    );

    // 1 & 2. User accepts only their own pending invitation (auth.uid() only, never caller-supplied userId)
    assert.match(p3Sql, /create or replace function public\.workspace_list_my_pending_invitations\(\)/i);
    assert.match(p3Sql, /where wm\.user_id = auth\.uid\(\)\s+and wm\.status = 'invited'/i);
    assert.match(p3Sql, /create or replace function public\.workspace_accept_invitation\(\s*p_workspace_id uuid\s*\)/i);
    assert.match(p3Sql, /v_user_id uuid := auth\.uid\(\);/i);
    assert.match(p3Sql, /No invitation found for your account in this workspace/i);
    assert.match(inviteActionsSrc, /p_workspace_id:\s*parsed\.data\.workspaceId/);
    assert.doesNotMatch(inviteActionsSrc, /p_user_id|p_target_user_id/);

    // 3, 4 & 5. Rejects unconfirmed email, suspended profile, and suspended workspace
    assert.match(p3Sql, /Confirm your email address before accepting this workspace invitation/i);
    assert.match(p3Sql, /Your account is suspended and cannot accept workspace invitations/i);
    assert.match(p3Sql, /Cannot accept invitation because this workspace is suspended/i);

    // 6 & 7. Idempotent duplicate acceptance + concurrency advisory locks + audit log
    assert.match(p3Sql, /pg_advisory_xact_lock\(\s*hashtext\('workspace_accept_invitation:' \|\| v_user_id::text \|\| ':' \|\| p_workspace_id::text\)\s*\)/i);
    assert.match(p3Sql, /'already_active', true/i);
    assert.match(p3Sql, /'invitation_accepted'/i);

    // 8-13. Persistent DB-backed delivery tracking, atomic 60s cooldown, concurrent lock, retryable failures, survives restarts
    assert.match(p3Sql, /create table if not exists private\.workspace_invitation_deliveries/i);
    assert.match(p3Sql, /revoke all on table private\.workspace_invitation_deliveries from public, anon, authenticated;/i);
    assert.match(p3Sql, /pg_advisory_xact_lock\(\s*hashtext\('invitation_delivery:' \|\| p_workspace_id::text \|\| ':' \|\| v_normalized_email\)\s*\)/i);
    assert.match(p3Sql, /d\.attempted_at > clock_timestamp\(\) - interval '60 seconds'/i);
    assert.match(p3Sql, /Please wait %s seconds before sending another invitation email/i);
    assert.match(p3Sql, /'support_invitation_resent'/i);
    assert.match(p3Sql, /'support_invitation_delivery_failed'/i);
    assert.match(p3Sql, /provider_error_category/i);
    assert.match(p3Sql, /provider_accepted_at/i);
    assert.match(superAdminActionsSrc, /platform_begin_invitation_delivery/);
    assert.match(superAdminActionsSrc, /platform_complete_invitation_delivery/);
    assert.match(superAdminActionsSrc, /resendWorkspaceInvitationInSupportAction/);
    assert.doesNotMatch(superAdminActionsSrc, /new Map<string, InviteDeliveryRecord>/);

    // 14. Ordinary tenant users cannot invoke administrative delivery RPCs
    assert.match(p3Sql, /An active verified support session is required for invitation delivery/i);
    assert.match(p3Sql, /Platform Super Admin access required/i);
    assert.match(p3Sql, /revoke all on function public\.platform_begin_invitation_delivery.*from public, anon;/i);
    assert.match(p3Sql, /revoke all on function public\.platform_complete_invitation_delivery.*from public, anon, authenticated;/i);
    assert.match(p3Sql, /revoke all on function public\.platform_list_invitation_deliveries.*from public, anon;/i);

    // 15. Auth callbacks guide invitees to /invitations while preserving normal sign-in and recovery
    assert.match(confirmRouteSrc, /type === "invite" && next === "\/" \? "\/invitations" : next/);
    assert.match(callbackRouteSrc, /workspace_list_my_pending_invitations/);
    assert.match(callbackRouteSrc, /\/invitations/);
    assert.match(invitePageSrc, /Pending Workspace Invitations/);
    assert.match(invitePageSrc, /Accept Invitation/);
    assert.match(dashboardSrc, /Resend Invitation/);
  });

  it("enforces unconditional delivery cooldown, single-pending concurrency, server-only completion binding, Auth email consistency, and safe error categories", () => {
    const p3Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130070000_workspace_invitation_acceptance_and_delivery_tracking.sql",
      ),
      "utf8",
    );
    const superAdminActionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );

    // 1. Cooldown enforced unconditionally for BOTH initial invitations and resends (no p_is_resend bypass)
    assert.doesNotMatch(p3Sql, /if\s+coalesce\(p_is_resend,\s*false\)\s+then/i);

    // 2 & 3. Concurrent initial & resend requests cannot create multiple simultaneous pending attempts
    assert.match(p3Sql, /workspace_invitation_deliveries_one_pending_uidx/i);
    assert.match(p3Sql, /An invitation delivery attempt is already in progress for this email/i);

    // 4, 5 & 6. Server-only completion bound to initiating admin, pending status, active session & delivery_type transition
    assert.match(p3Sql, /if v_delivery_status <> 'pending' then/i);
    assert.match(p3Sql, /Only the initiating administrator may finalize this invitation delivery/i);
    assert.match(p3Sql, /Invalid delivery type transition/i);
    assert.match(
      p3Sql,
      /revoke all on function public\.platform_complete_invitation_delivery\(uuid, uuid, boolean, text, text\) from public, anon, authenticated;/i,
    );
    assert.match(
      p3Sql,
      /grant execute on function public\.platform_complete_invitation_delivery\(uuid, uuid, boolean, text, text\) to service_role;/i,
    );
    assert.match(
      superAdminActionsSrc,
      /adminAuthClient\.rpc\(\s*"platform_complete_invitation_delivery"/,
    );

    // 7. Target Auth user & email consistency enforced in platform_begin_invitation_delivery
    assert.match(p3Sql, /Target Auth user record not found/i);
    assert.match(p3Sql, /Target user email does not match the Auth user record/i);

    // 8 & 9. Safe error categorization + provider_accepted_at rename (never stores raw provider tokens/strings)
    assert.doesNotMatch(p3Sql, /\bconfirmed_at\b/i);
    assert.match(p3Sql, /'rate_limited'/i);
    assert.match(p3Sql, /'provider_unavailable'/i);
    assert.match(superAdminActionsSrc, /categorizeAuthProviderError/);
    assert.match(superAdminActionsSrc, /providerAcceptedAt/);
    assert.doesNotMatch(superAdminActionsSrc, /p_provider_error/);
  });

  it("enforces stale pending delivery lease recovery, unknown outcome preservation, post-expiry completion, and session provenance", () => {
    const p3Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130070000_workspace_invitation_acceptance_and_delivery_tracking.sql",
      ),
      "utf8",
    );
    const superAdminActionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    const dashboardSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-dashboard.tsx"),
      "utf8",
    );

    // 1 & 2. Delivery lease/expiry + stale pending recovery to explicit 'unknown' + audit event
    assert.match(p3Sql, /delivery_status text not null check \(delivery_status in \('pending', 'sent', 'failed', 'unknown'\)\)/i);
    assert.match(p3Sql, /lease_expires_at timestamptz not null/i);
    assert.match(p3Sql, /stale_recovered_at timestamptz/i);
    assert.match(p3Sql, /v_attempted_at \+ interval '120 seconds'/i);
    assert.match(p3Sql, /'support_invitation_delivery_unknown'/i);

    // 3. Support session provenance stored at reservation and preserved across completion/audit,
    //    with ON DELETE SET NULL on support_session_id and requested_by_user_id to preserve delivery history
    assert.match(p3Sql, /support_session_id uuid references private\.platform_support_sessions\(id\) on delete set null/i);
    assert.match(p3Sql, /requested_by_user_id uuid references auth\.users\(id\) on delete set null/i);
    assert.match(p3Sql, /'outcome_unknown'/i);
    assert.match(p3Sql, /set delivery_status = 'unknown',[\s\S]*provider_error_category = 'outcome_unknown'/i);
    assert.match(p3Sql, /v_session_id := private\.current_support_session_id\(p_workspace_id\)/i);
    assert.match(p3Sql, /'support_session_id', v_support_session_id/i);

    // 4. Completion allowed after session expiry if validly reserved, while blocking stale/unknown late completions
    assert.match(p3Sql, /if v_delivery_status = 'unknown' then[\s\S]*Invitation delivery record was already marked unknown after lease expiry/i);
    assert.match(p3Sql, /Validly reserved support session record is required to finalize invitation delivery/i);

    // 5. Truthful delivery status + explicit unknown warning in Server Action and Admin UI
    assert.match(p3Sql, /when d\.delivery_status = 'pending' and d\.lease_expires_at <= clock_timestamp\(\) then 'unknown'/i);
    assert.match(superAdminActionsSrc, /previousOutcomeUnknown/);
    assert.match(superAdminActionsSrc, /previous delivery outcome could not be determined/i);
    assert.match(superAdminActionsSrc, /listWorkspaceInvitationDeliveriesAction/);
    assert.match(dashboardSrc, /Previous provider outcome could not be determined/);
    assert.match(dashboardSrc, /delivery: \{latestDelivery\.deliveryStatus\}/);
  });

  it("parses real platform_list_workspace_members JSONB shape across pages for active, invited, and suspended members", async () => {
    const page1Payload = {
      workspace_id: "00000000-0000-4000-8000-000000000001",
      items: [
        {
          id: "m1",
          user_id: "u1",
          full_name: "Active Owner",
          email: "owner@example.com",
          role: "owner",
          member_status: "active",
          account_status: "active",
          joined_at: "2026-11-01T00:00:00Z",
        },
        {
          id: "m2",
          user_id: "u2",
          full_name: "Suspended Member",
          email: "suspended@example.com",
          role: "member",
          member_status: "suspended",
          account_status: "active",
          joined_at: "2026-11-02T00:00:00Z",
        },
      ],
      total_count: 105,
      page: 1,
      page_size: 100,
      has_more: true,
    };

    const page2Payload = {
      workspace_id: "00000000-0000-4000-8000-000000000001",
      items: [
        {
          id: "m101",
          user_id: "u101",
          full_name: "Invited Beyond Page 1",
          email: "invited.page2@example.com",
          role: "admin",
          member_status: "invited",
          account_status: "active",
          joined_at: "2026-11-03T00:00:00Z",
        },
      ],
      total_count: 105,
      page: 2,
      page_size: 100,
      has_more: false,
    };

    const parsedPage1 = parseWorkspaceMembersRpcPayload(page1Payload);
    assert.equal(parsedPage1.items.length, 2);
    assert.equal(parsedPage1.hasMore, true);
    assert.equal(parsedPage1.items[0].memberStatus, "active");
    assert.equal(parsedPage1.items[1].memberStatus, "suspended");

    const fetchPage = async (page: number) => ({
      data: page === 1 ? page1Payload : page2Payload,
      error: null,
    });

    const activeMatch = await findWorkspaceMemberByEmail(fetchPage, "owner@example.com");
    assert.equal(activeMatch.member?.memberStatus, "active");
    assert.equal(activeMatch.member?.userId, "u1");

    const suspendedMatch = await findWorkspaceMemberByEmail(fetchPage, "suspended@example.com");
    assert.equal(suspendedMatch.member?.memberStatus, "suspended");

    const page2InvitedMatch = await findWorkspaceMemberByEmail(
      fetchPage,
      "invited.page2@example.com",
    );
    assert.equal(page2InvitedMatch.member?.memberStatus, "invited");
    assert.equal(page2InvitedMatch.member?.userId, "u101");

    const missingMatch = await findWorkspaceMemberByEmail(fetchPage, "newuser@example.com");
    assert.equal(missingMatch.member, null);
    assert.equal(missingMatch.error, null);
  });

  it("enforces workflow compatibility, platform audit support_session_id, exit error handling, secure cookies, and callback user filter", () => {
    const p2Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130053253_platform_full_admin_support_sessions.sql",
      ),
      "utf8",
    );
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    const appShellSrc = fs.readFileSync(
      path.resolve("src/components/layout/app-shell.tsx"),
      "utf8",
    );
    const callbackSrc = fs.readFileSync(
      path.resolve("src/app/auth/callback/route.ts"),
      "utf8",
    );

    // 1. Invitation RPC lookup uses findWorkspaceMemberByEmail & memberStatus
    assert.match(actionsSrc, /findWorkspaceMemberByEmail/);
    assert.match(actionsSrc, /matchedMember\.memberStatus === "active"/);
    assert.match(actionsSrc, /matchedMember\.memberStatus === "suspended"/);
    assert.match(actionsSrc, /matchedMember\.memberStatus !== "invited"/);

    // 2. Recurring budgets & approval workflows support verified support sessions while preserving maker-checker & auth.uid()
    assert.match(p2Sql, /create or replace function public\.advance_my_recurring_budgets/i);
    assert.match(p2Sql, /private\.is_platform_support_session_for_workspace\(ws_id\)/i);
    assert.match(p2Sql, /create or replace function public\.process_approval_decision/i);
    assert.match(p2Sql, /v_support_session_id := private\.current_support_session_id\(v_req\.workspace_id\)/i);
    assert.match(p2Sql, /Maker-checker rule: requester cannot approve or reject their own request/i);

    // 3. Platform audit metadata includes server-verified support_session_id across member RPCs
    const sessionIdMatches = p2Sql.match(/'support_session_id',\s*v_support_session_id/gi);
    assert.ok((sessionIdMatches?.length ?? 0) >= 3);

    // 4. Support exit checks action result before navigating and surfaces errors
    assert.match(appShellSrc, /const res = await exitPlatformSupportWorkspaceAction\(\)/);
    assert.match(appShellSrc, /if \(res\.status !== "success"\)/);
    assert.match(appShellSrc, /setExitSupportError/);

    // 5. Secure flag on support cookies & user_id filter in auth callback
    assert.match(actionsSrc, /const isProd = process\.env\.NODE_ENV === "production"/);
    assert.match(actionsSrc, /secure:\s*isProd/);
    assert.match(callbackSrc, /\.eq\("user_id",\s*data\.user\.id\)/);
  });

  it("explicitly rejects NULL and invalid p_decision values in process_approval_decision before any approval_decisions or approval_requests write", () => {
    const p2Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130053253_platform_full_admin_support_sessions.sql",
      ),
      "utf8",
    );

    const fnStart = p2Sql.indexOf("create or replace function public.process_approval_decision");
    assert.ok(fnStart > 0);
    const fnBody = p2Sql.slice(fnStart);

    const nullGuardPos = fnBody.search(
      /if p_decision is null or p_decision not in \('approved', 'rejected', 'cancelled'\) then/i,
    );
    const selectReqPos = fnBody.search(/from public\.approval_requests/i);
    const insertDecisionPos = fnBody.search(/insert into public\.approval_decisions/i);
    const updateReqPos = fnBody.search(/update public\.approval_requests/i);
    const finalApprovedGuardPos = fnBody.search(
      /if p_decision is distinct from 'approved' then\s+raise exception 'Invalid approval decision/i,
    );

    assert.ok(nullGuardPos > 0, "NULL/invalid decision guard must exist");
    assert.ok(nullGuardPos < selectReqPos, "NULL/invalid guard must run before reading approval_requests");
    assert.ok(nullGuardPos < insertDecisionPos, "NULL/invalid guard must run before any approval_decisions insert");
    assert.ok(nullGuardPos < updateReqPos, "NULL/invalid guard must run before any approval_requests update");
    assert.ok(finalApprovedGuardPos > 0, "Final approval branch must explicitly require p_decision = 'approved'");

    const finalApprovalInsertPos = fnBody.indexOf("'approved', v_clean_comment");
    assert.ok(
      finalApprovedGuardPos < finalApprovalInsertPos,
      "Final 'approved' guard must precede the final approval_decisions insert",
    );
  });

  it("restricts raw support token issuance to server-only service_role and gives verified support sessions precedence over viewer memberships in process_approval_decision", () => {
    const p2Sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261130053253_platform_full_admin_support_sessions.sql",
      ),
      "utf8",
    );
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );

    // 1. Authenticated/anon browser clients cannot call platform_start_support_session or retrieve raw token
    assert.match(
      p2Sql,
      /drop function if exists public\.platform_start_support_session\(uuid, text\);/i,
    );
    assert.match(
      p2Sql,
      /revoke all on function public\.platform_start_support_session\(uuid, uuid, text\) from public, anon, authenticated;/i,
    );
    assert.match(
      p2Sql,
      /grant execute on function public\.platform_start_support_session\(uuid, uuid, text\) to service_role;/i,
    );
    assert.doesNotMatch(
      p2Sql,
      /grant execute on function public\.platform_start_support_session.*to authenticated/i,
    );

    // Server action invokes platform_start_support_session via service_role and keeps token in HttpOnly cookie only
    assert.match(
      actionsSrc,
      /adminServiceClient\.rpc\(\s*"platform_start_support_session"/,
    );
    assert.match(actionsSrc, /p_admin_user_id:\s*auth\.userId/);
    assert.doesNotMatch(
      actionsSrc,
      /auth\.supabase\.rpc\(\s*"platform_start_support_session"/,
    );

    // 2. Verified support session takes precedence over existing viewer/member role in process_approval_decision
    const fnStart = p2Sql.indexOf(
      "create or replace function public.process_approval_decision",
    );
    assert.ok(fnStart > 0);
    const fnBody = p2Sql.slice(fnStart);
    const supportCheckPos = fnBody.search(
      /v_support_session_id := private\.current_support_session_id\(v_req\.workspace_id\)/i,
    );
    const memberRolePos = fnBody.search(
      /v_actor_role := private\.get_workspace_member_role\(v_req\.workspace_id, v_uid\)/i,
    );
    assert.ok(supportCheckPos > 0 && memberRolePos > 0);
    assert.ok(
      supportCheckPos < memberRolePos,
      "Verified support session check must precede workspace_members role lookup so viewer/member roles cannot override support mode",
    );
  });

  it("enforces operational multi-tenant Super Admin directory queries, strict admin separation, member-invite workflow, and 4-state health diagnostics", () => {
    // 1. Service Role Key evaluation distinguishes healthy, warning, and not_configured without exposing secrets
    assert.deepEqual(evaluateServiceRoleKeyStatus(undefined), {
      configured: false,
      status: "not_configured",
    });
    assert.deepEqual(evaluateServiceRoleKeyStatus("placeholder-key-1234567890"), {
      configured: true,
      status: "warning",
    });
    assert.deepEqual(
      evaluateServiceRoleKeyStatus("sb_secret_test_1234567890abcdef"),
      { configured: true, status: "healthy" },
    );

    // 2. Operational SQL RPCs enforce Super Admin auth, multi-filter, sort, and accurate member counts
    const opSql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261202000000_super_admin_operational_queries.sql",
      ),
      "utf8",
    );
    assert.match(opSql, /create or replace function public\.platform_list_users_operational_page/i);
    assert.match(opSql, /create or replace function public\.platform_get_user_detail/i);
    assert.match(opSql, /create or replace function public\.platform_get_workspace_detail/i);
    assert.match(opSql, /create or replace function public\.platform_list_workspace_members_filtered/i);
    assert.match(opSql, /create or replace function public\.platform_list_audit_logs_filtered/i);
    assert.match(opSql, /'total_member_count'/i);
    assert.match(opSql, /'active_member_count'/i);

    // 3. Dedicated User Profile & Workspace Management routes exist and Grant Super Admin UI is removed
    assert.ok(
      fs.existsSync(path.resolve("src/app/super-admin/users/[id]/page.tsx")),
    );
    assert.ok(
      fs.existsSync(
        path.resolve("src/app/super-admin/workspaces/[id]/page.tsx"),
      ),
    );
    const dashboardSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-dashboard.tsx"),
      "utf8",
    );
    assert.doesNotMatch(dashboardSrc, /Grant Super Admin/);
    assert.doesNotMatch(dashboardSrc, /grantPlatformAdminAction/);
    assert.match(dashboardSrc, /Recent User Registrations/);
    assert.match(dashboardSrc, /Not Configured/);
  });

  it("enforces Super Admin CRUD, multi-workspace membership, role separation, and audit attribution", () => {
    const crudSql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/20261202010000_super_admin_crud_operations.sql",
      ),
      "utf8",
    );
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    const exportRouteSrc = fs.readFileSync(
      path.resolve("src/app/api/super-admin/export-users/route.ts"),
      "utf8",
    );
    const userDetailSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-user-detail.tsx"),
      "utf8",
    );
    const wsDetailSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-workspace-detail.tsx"),
      "utf8",
    );
    const dashboardSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-dashboard.tsx"),
      "utf8",
    );

    // 1. Direct user creation: Auth admin provisioning with password + email_confirm: true, NO invitation emails, fail-closed ban on DB failure
    assert.match(actionsSrc, /export async function createPlatformUserAction/);
    assert.match(actionsSrc, /Password needs at least 12 characters\./);
    assert.match(actionsSrc, /Passwords do not match\./);
    assert.match(actionsSrc, /adminSvc\.client\.auth\.admin\.createUser/);
    assert.match(actionsSrc, /password:\s*parsed\.data\.password/);
    assert.match(actionsSrc, /email_confirm:\s*true/);
    assert.match(actionsSrc, /p_account_status:\s*"active"/);
    const createUserSlice = actionsSrc.slice(
      actionsSrc.indexOf("export async function createPlatformUserAction"),
      actionsSrc.indexOf("const updateUserProfileSchema"),
    );
    assert.doesNotMatch(createUserSlice, /inviteUserByEmail/);
    assert.doesNotMatch(createUserSlice, /signInWithOtp/);
    assert.doesNotMatch(createUserSlice, /emailSent/);
    assert.doesNotMatch(createUserSlice, /\.catch\(\(\) => undefined\)/);
    assert.match(createUserSlice, /applyFailClosedAuthBan/);
    assert.doesNotMatch(createUserSlice, /console\.(log|info|warn|error).*password/i);
    const provisionSqlSlice = crudSql.slice(
      crudSql.indexOf("create or replace function public.platform_provision_user"),
      crudSql.indexOf("-- 2. Update User Profile"),
    );
    assert.match(provisionSqlSlice, /create or replace function public\.platform_provision_user/i);
    assert.match(provisionSqlSlice, /'user_created'/);
    assert.doesNotMatch(provisionSqlSlice, /password/i);
    assert.match(dashboardSrc, /Create Account/);
    assert.match(dashboardSrc, /No invitation email is required\./);

    // 2. Duplicate email protection in user creation
    assert.match(actionsSrc, /An account with this email already exists/);

    // 3. Multi-workspace assignment, role changes, membership suspension & removal
    assert.match(crudSql, /create or replace function public\.platform_admin_assign_workspace_member/i);
    assert.match(crudSql, /create or replace function public\.platform_admin_remove_workspace_member/i);
    assert.match(crudSql, /pg_advisory_xact_lock\(hashtext\('workspace_members:' \|\| p_workspace_id::text\)\)/i);
    assert.match(crudSql, /Cannot demote or suspend the last active workspace owner/i);
    assert.match(crudSql, /Cannot remove the last active workspace owner/i);
    assert.match(crudSql, /'workspace_member_added'/);
    assert.match(crudSql, /'workspace_member_removed'/);

    // 4. Workspace creation + initial owner/admin + edit details + audit
    assert.match(crudSql, /create or replace function public\.platform_create_workspace/i);
    assert.match(crudSql, /create or replace function public\.platform_update_workspace/i);
    assert.match(crudSql, /'workspace_created'/);
    assert.match(crudSql, /'workspace_updated'/);
    assert.match(actionsSrc, /export async function createPlatformWorkspaceAction/);
    assert.match(actionsSrc, /export async function updatePlatformWorkspaceAction/);

    // 5. Password reset & invitation resend with audit attribution
    assert.match(actionsSrc, /export async function sendUserPasswordResetAction/);
    assert.match(actionsSrc, /export async function resendUserAccountInviteAction/);
    assert.match(crudSql, /create or replace function public\.platform_record_auth_admin_audit/i);
    assert.match(crudSql, /'password_reset_sent'/);
    assert.match(crudSql, /'user_invitation_resent'/);

    // 6. Strict Super Admin authorization on all new RPCs & export route
    const superAdminChecks = crudSql.match(/private\.is_platform_super_admin\(\)/gi);
    assert.ok((superAdminChecks?.length ?? 0) >= 7);
    assert.match(crudSql, /revoke all on function public\.platform_create_workspace.*from public, anon/i);
    assert.match(exportRouteSrc, /requirePlatformSuperAdminMutation\("api"\)/);
    assert.match(exportRouteSrc, /csvSafeCell/);

    // 7. UI controls present on Dashboard, User Detail, and Workspace Detail
    assert.match(dashboardSrc, /Add User/);
    assert.match(dashboardSrc, /Export Users/);
    assert.match(dashboardSrc, /Create Workspace/);
    assert.match(userDetailSrc, /Send Password Reset/);
    assert.match(userDetailSrc, /Resend Invitation/);
    assert.match(userDetailSrc, /Save Profile/);
    assert.match(wsDetailSrc, /Add Existing User to/);
    assert.match(wsDetailSrc, /Edit Workspace Details/);
  });

  it("handles Auth ban failures explicitly in both orphan-ban and initial-suspension paths without swallowing errors", async () => {
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    const createUserSlice = actionsSrc.slice(
      actionsSrc.indexOf("export async function createPlatformUserAction"),
      actionsSrc.indexOf("const updateUserProfileSchema"),
    );

    // 1. Returned Auth error & thrown exception in applyFailClosedAuthBan are surfaced explicitly
    const returnedErrResult = await applyFailClosedAuthBan(
      {
        updateUserById: async () => ({
          error: { message: "Auth admin rate limit exceeded" },
        }),
      },
      "33333333-3333-4333-8333-333333333333",
    );
    assert.deepEqual(returnedErrResult, {
      ok: false,
      errorMessage: "Auth admin rate limit exceeded",
    });

    const thrownErrResult = await applyFailClosedAuthBan(
      {
        updateUserById: async () => {
          throw new Error("Network timeout calling Auth admin");
        },
      },
      "33333333-3333-4333-8333-333333333333",
    );
    assert.deepEqual(thrownErrResult, {
      ok: false,
      errorMessage: "Network timeout calling Auth admin",
    });

    const okResult = await applyFailClosedAuthBan(
      {
        updateUserById: async (_uid, attrs) => {
          assert.equal(attrs.ban_duration, "876000h");
          return { error: null };
        },
      },
      "33333333-3333-4333-8333-333333333333",
    );
    assert.deepEqual(okResult, { ok: true });

    // 2. DB provisioning fails + Auth ban fails -> explicit CRITICAL error naming newUserId
    const rpcErrIdx = createUserSlice.indexOf("if (rpcErr)");
    const finalRevalidateIdx = createUserSlice.lastIndexOf(
      'revalidatePath("/super-admin");',
    );
    assert.ok(rpcErrIdx > 0 && finalRevalidateIdx > rpcErrIdx);
    const rpcErrBranch = createUserSlice.slice(rpcErrIdx, finalRevalidateIdx);
    assert.match(rpcErrBranch, /applyFailClosedAuthBan/);
    assert.match(rpcErrBranch, /if \(!banRes\.ok\)/);
    assert.match(rpcErrBranch, /CRITICAL:.*newUserId/);
    assert.doesNotMatch(rpcErrBranch, /status:\s*"success"/);
  });

  it("enforces empty Add User defaults, always-active provisioning, inline validation, and directory refresh", () => {
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/super-admin-actions.ts"),
      "utf8",
    );
    const dashboardSrc = fs.readFileSync(
      path.resolve("src/components/super-admin/super-admin-dashboard.tsx"),
      "utf8",
    );
    const appLayoutSrc = fs.readFileSync(
      path.resolve("src/app/(app)/layout.tsx"),
      "utf8",
    );
    const onboardingPageSrc = fs.readFileSync(
      path.resolve("src/app/onboarding/company/page.tsx"),
      "utf8",
    );
    const onboardingFormSrc = fs.readFileSync(
      path.resolve("src/components/onboarding/company-onboarding-form.tsx"),
      "utf8",
    );

    const createUserSection = actionsSrc.slice(
      actionsSrc.indexOf("const createPlatformUserSchema"),
      actionsSrc.indexOf("const updateUserProfileSchema"),
    );
    assert.match(createUserSection, /p_memberships:\s*\[\]/);
    assert.match(createUserSection, /p_account_status:\s*"active"/);
    assert.doesNotMatch(createUserSection, /parsed\.data\.memberships/);
    assert.doesNotMatch(createUserSection, /accountStatus/);
    assert.match(createUserSection, /createRes\.error\?\.message/);
    assert.match(createUserSection, /formatPlatformDbError\(rpcErr\)/);

    assert.doesNotMatch(dashboardSrc, /newUserMemberships/);
    assert.doesNotMatch(dashboardSrc, /Assign Workspace/);
    assert.doesNotMatch(dashboardSrc, /newUserStatus/);
    assert.doesNotMatch(dashboardSrc, /add-user-status/);
    assert.doesNotMatch(dashboardSrc, /Aarav Mehta|aarav@company\.com/);
    assert.match(dashboardSrc, /Password needs at least 12 characters\./);
    assert.match(dashboardSrc, /Passwords do not match\./);
    assert.match(dashboardSrc, /await fetchUsersPage\(1, userSearch, userFilter\)/);
    assert.match(dashboardSrc, /autoComplete="name"/);
    assert.match(dashboardSrc, /autoComplete="email"/);
    assert.match(dashboardSrc, /autoComplete="new-password"/);

    assert.match(appLayoutSrc, /hasActiveCompanyWorkspace/);
    assert.match(appLayoutSrc, /redirect\("\/onboarding\/company"\)/);
    assert.match(onboardingPageSrc, /CompanyOnboardingForm/);
    assert.match(onboardingFormSrc, /createCompanyWorkspaceAction/);
  });
});
