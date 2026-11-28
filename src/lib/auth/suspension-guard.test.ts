import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  evaluateActiveAccountAndWorkspaceAccess,
  evaluateActiveUserAccess,
  filterAuthorizedActiveWorkspaceIds,
} from "./suspension-guard.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";
const WS_ACTIVE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_SUSPENDED = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WS_OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("P0 Profile Suspension Enforcement", () => {
  it("allows active profile to access permitted workspace resources", () => {
    const userDecision = evaluateActiveUserAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
    });
    assert.deepEqual(userDecision, { allowed: true });

    const wsDecision = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: {
        id: WS_ACTIVE,
        status: "active",
        owner_user_id: USER_ID,
      },
      membershipRecord: {
        workspace_id: WS_ACTIVE,
        role: "owner",
        status: "active",
      },
    });
    assert.deepEqual(wsDecision, { allowed: true });
  });

  it("blocks suspended profile from business actions even with valid JWT and active workspace", () => {
    const userDecision = evaluateActiveUserAccess({
      userId: USER_ID,
      profileAccountStatus: "suspended",
    });
    assert.equal(userDecision.allowed, false);
    assert.equal(userDecision.status, 403);
    assert.equal(userDecision.code, "account_suspended");

    const wsDecision = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "suspended",
      workspaceRecord: {
        id: WS_ACTIVE,
        status: "active",
        owner_user_id: USER_ID,
      },
      membershipRecord: {
        workspace_id: WS_ACTIVE,
        role: "owner",
        status: "active",
      },
    });
    assert.equal(wsDecision.allowed, false);
    assert.equal(wsDecision.status, 403);
    assert.equal(wsDecision.code, "account_suspended");
  });

  it("blocks suspended profile from Search API even when requesting active authorized workspaces", () => {
    const searchAuth = filterAuthorizedActiveWorkspaceIds({
      requestedIds: [WS_ACTIVE],
      userId: USER_ID,
      profileAccountStatus: "suspended",
      workspaceRows: [
        { id: WS_ACTIVE, status: "active", owner_user_id: USER_ID },
      ],
      memberWorkspaceIds: new Set([WS_ACTIVE]),
    });

    assert.equal(searchAuth.allowed, false);
    assert.equal(searchAuth.status, 403);
    assert.deepEqual(searchAuth.workspaceIds, []);
  });
});

describe("P0 Workspace Suspension Enforcement", () => {
  it("allows active member of active workspace", () => {
    const decision = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: {
        id: WS_ACTIVE,
        status: "active",
        owner_user_id: OTHER_USER_ID,
      },
      membershipRecord: {
        workspace_id: WS_ACTIVE,
        role: "member",
        status: "active",
      },
    });
    assert.deepEqual(decision, { allowed: true });
  });

  it("blocks member and owner of suspended workspace from business actions despite valid JWT", () => {
    const decision = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: {
        id: WS_SUSPENDED,
        status: "suspended",
        owner_user_id: USER_ID,
      },
      membershipRecord: {
        workspace_id: WS_SUSPENDED,
        role: "owner",
        status: "active",
      },
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.status, 403);
    assert.equal(decision.code, "workspace_suspended");
  });

  it("excludes suspended workspaces from Search API while preserving active authorized ones", () => {
    const searchAuth = filterAuthorizedActiveWorkspaceIds({
      requestedIds: [WS_ACTIVE, WS_SUSPENDED],
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRows: [
        { id: WS_ACTIVE, status: "active", owner_user_id: USER_ID },
        { id: WS_SUSPENDED, status: "suspended", owner_user_id: USER_ID },
      ],
      memberWorkspaceIds: new Set([WS_ACTIVE, WS_SUSPENDED]),
    });

    assert.equal(searchAuth.allowed, true);
    assert.equal(searchAuth.status, 200);
    assert.deepEqual(searchAuth.workspaceIds, [WS_ACTIVE]);
  });

  it("returns empty workspaceIds in Search API when only suspended workspace is requested", () => {
    const searchAuth = filterAuthorizedActiveWorkspaceIds({
      requestedIds: [WS_SUSPENDED],
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRows: [
        { id: WS_SUSPENDED, status: "suspended", owner_user_id: USER_ID },
      ],
      memberWorkspaceIds: new Set([WS_SUSPENDED]),
    });

    assert.equal(searchAuth.allowed, true);
    assert.deepEqual(searchAuth.workspaceIds, []);
  });
});

describe("P0 Membership & Cross-Workspace Isolation", () => {
  it("denies non-member and removed member access", () => {
    const nonMember = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: {
        id: WS_ACTIVE,
        status: "active",
        owner_user_id: OTHER_USER_ID,
      },
      membershipRecord: null,
    });
    assert.equal(nonMember.allowed, false);
    assert.equal(nonMember.status, 403);
    assert.equal(nonMember.code, "membership_inactive");

    const removedMember = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: {
        id: WS_ACTIVE,
        status: "active",
        owner_user_id: OTHER_USER_ID,
      },
      membershipRecord: {
        workspace_id: WS_ACTIVE,
        role: "member",
        status: "removed",
      },
    });
    assert.equal(removedMember.allowed, false);
    assert.equal(removedMember.status, 403);
    assert.equal(removedMember.code, "membership_inactive");
  });

  it("denies missing workspace and filters out unauthorized cross-workspace IDs", () => {
    const missingWs = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: null,
    });
    assert.equal(missingWs.allowed, false);
    assert.equal(missingWs.status, 403);
    assert.equal(missingWs.code, "workspace_unauthorized");

    const crossWs = filterAuthorizedActiveWorkspaceIds({
      requestedIds: [WS_ACTIVE, WS_OTHER],
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRows: [
        { id: WS_ACTIVE, status: "active", owner_user_id: USER_ID },
        { id: WS_OTHER, status: "active", owner_user_id: OTHER_USER_ID },
      ],
      memberWorkspaceIds: new Set([WS_ACTIVE]),
    });
    assert.equal(crossWs.allowed, true);
    assert.deepEqual(crossWs.workspaceIds, [WS_ACTIVE]);
  });
});

describe("P0 Fail-Closed Behavior & Secret Redaction", () => {
  it("fails closed with 401 when unauthenticated and 503 when DB status checks error", () => {
    const unauth = evaluateActiveAccountAndWorkspaceAccess({
      userId: null,
      workspaceRecord: { id: WS_ACTIVE, status: "active", owner_user_id: USER_ID },
    });
    assert.equal(unauth.allowed, false);
    assert.equal(unauth.status, 401);

    const profileErr = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileError: { code: "08006", message: "connection failure secret_dsn" },
      workspaceRecord: { id: WS_ACTIVE, status: "active", owner_user_id: USER_ID },
    });
    assert.equal(profileErr.allowed, false);
    assert.equal(profileErr.status, 503);
    assert.doesNotMatch(profileErr.reason, /secret_dsn|08006/);

    const wsErr = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: null,
      workspaceError: { code: "XX000", message: "internal pg error" },
    });
    assert.equal(wsErr.allowed, false);
    assert.equal(wsErr.status, 503);
    assert.doesNotMatch(wsErr.reason, /internal pg error|XX000/);

    const searchErr = filterAuthorizedActiveWorkspaceIds({
      requestedIds: [WS_ACTIVE],
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRows: null,
      workspaceError: { code: "57014", message: "statement timeout" },
      memberWorkspaceIds: new Set(),
    });
    assert.equal(searchErr.allowed, false);
    assert.equal(searchErr.status, 503);
    assert.deepEqual(searchErr.workspaceIds, []);
  });
});

describe("P0 RLS Migration & Route Wiring Invariants", () => {
  it("verifies migration 20261128172229 hardens all 4 RLS helpers without recursion or anon grants", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261128172229_rls_suspension_enforcement.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    assert.match(sql, /create or replace function private\.is_workspace_member/i);
    assert.match(sql, /create or replace function private\.is_workspace_owner/i);
    assert.match(sql, /create or replace function private\.is_workspace_admin_or_owner/i);
    assert.match(sql, /create or replace function private\.can_access_person/i);

    assert.match(sql, /coalesce\(w\.status,\s*'active'\)\s*=\s*'active'/i);
    assert.match(sql, /coalesce\(p\.account_status,\s*'active'\)\s*=\s*'active'/i);
    assert.match(sql, /pr\.account_status\s*=\s*'suspended'/i);
    assert.match(sql, /security definer/i);
    assert.match(sql, /set search_path = ''/i);
    assert.match(sql, /revoke all on function private\.is_workspace_member\(uuid\) from public, anon;/i);
    assert.match(sql, /grant execute on function private\.is_workspace_member\(uuid\) to authenticated;/i);
  });

  it("verifies migration 20261128172240 enforces explicit active allowlist in can_access_person", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261128172240_can_access_person_allowlist.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    assert.match(sql, /create or replace function private\.can_access_person/i);
    assert.match(sql, /pr\.account_status\s*=\s*'active'/i);
    assert.match(sql, /w\.status\s*=\s*'active'/i);
    assert.doesNotMatch(sql, /account_status\s*=\s*'suspended'/i);
    assert.doesNotMatch(sql, /w\.status\s*=\s*'suspended'/i);
    assert.match(sql, /security definer/i);
    assert.match(sql, /set search_path = ''/i);
    assert.match(sql, /revoke all on function private\.can_access_person\(uuid\) from public, anon;/i);
    assert.match(sql, /grant execute on function private\.can_access_person\(uuid\) to authenticated;/i);
  });

  it("verifies migration 20261128172859 enforces INNER JOIN to profiles and strict active status in all 3 workspace helpers", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261128172859_strict_workspace_profile_authorization.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    assert.match(sql, /create or replace function private\.is_workspace_member/i);
    assert.match(sql, /create or replace function private\.is_workspace_owner/i);
    assert.match(sql, /create or replace function private\.is_workspace_admin_or_owner/i);
    assert.doesNotMatch(sql, /can_access_person/i);

    assert.doesNotMatch(sql, /\bleft\s+join\b/i);
    assert.doesNotMatch(sql, /\bcoalesce\b/i);

    const profileJoins = sql.match(/join\s+public\.profiles\s+p\s+on\s+p\.id\s*=\s*wm\.user_id/gi) ?? [];
    assert.equal(profileJoins.length, 3);

    const wsActiveChecks = sql.match(/w\.status\s*=\s*'active'/gi) ?? [];
    assert.equal(wsActiveChecks.length, 3);

    const profileActiveChecks = sql.match(/p\.account_status\s*=\s*'active'/gi) ?? [];
    assert.equal(profileActiveChecks.length, 3);

    assert.match(sql, /security definer/i);
    assert.match(sql, /set search_path = ''/i);
    assert.match(sql, /revoke all on function private\.is_workspace_member\(uuid\) from public, anon;/i);
    assert.match(sql, /grant execute on function private\.is_workspace_member\(uuid\) to authenticated;/i);
    assert.match(sql, /revoke all on function private\.is_workspace_owner\(uuid\) from public, anon;/i);
    assert.match(sql, /grant execute on function private\.is_workspace_owner\(uuid\) to authenticated;/i);
    assert.match(sql, /revoke all on function private\.is_workspace_admin_or_owner\(uuid\) from public, anon;/i);
    assert.match(sql, /grant execute on function private\.is_workspace_admin_or_owner\(uuid\) to authenticated;/i);
  });

  it("verifies migration 20261128172916 closes direct owner bypasses on people and workspaces_insert", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase/migrations/20261128172916_close_direct_owner_suspension_bypasses.sql",
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    // people_select_member delegates to hardened private.can_access_person(id)
    assert.match(sql, /create policy "people_select_member"[\s\S]*?using \(private\.can_access_person\(id\)\)/i);

    // people_update_member preserves admin/owner branch and enforces active profile + active workspace on owner branch
    assert.match(sql, /create policy "people_update_member"[\s\S]*?private\.is_workspace_admin_or_owner\(workspace_id\)/i);
    assert.doesNotMatch(sql, /create policy "people_update_member"[\s\S]*?can_access_person/i);

    // people_delete_authorized preserves workspace_owner branch and enforces active profile + active workspace
    assert.match(sql, /create policy "people_delete_authorized"[\s\S]*?private\.is_workspace_owner\(workspace_id\)/i);
    assert.doesNotMatch(sql, /create policy "people_delete_authorized"[\s\S]*?can_access_person/i);

    // workspaces_insert_company_owner requires status = 'active' and active profile
    assert.match(sql, /create policy "workspaces_insert_company_owner"[\s\S]*?status = 'active'[\s\S]*?pr\.account_status = 'active'/i);

    // All owner/insert branches require explicit 'active' status (no blocklist)
    const profileActiveChecks = sql.match(/pr\.account_status\s*=\s*'active'/gi) ?? [];
    assert.equal(profileActiveChecks.length, 4);

    // Intentional suspension-visibility policies remain untouched
    assert.doesNotMatch(sql, /drop policy if exists "profiles_select_own"/i);
    assert.doesNotMatch(sql, /drop policy if exists "profiles_update_own"/i);
    assert.doesNotMatch(sql, /drop policy if exists "workspaces_select_member"/i);
  });

  it("verifies business-actions.ts and search API use suspension-guard helpers", () => {
    const actionsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/actions/business-actions.ts"),
      "utf8",
    );
    assert.match(actionsSrc, /evaluateActiveAccountAndWorkspaceAccess/);
    assert.match(actionsSrc, /evaluateActiveUserAccess/);
    assert.match(actionsSrc, /requireAuthedActiveUser/);

    const searchSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/api/search/route.ts"),
      "utf8",
    );
    assert.match(searchSrc, /filterAuthorizedActiveWorkspaceIds/);
    assert.match(searchSrc, /no-store, max-age=0/);
  });
});

describe("Release 1.1 Explicit Active Status Allowlist & Edge Cases", () => {
  const disallowedStatuses = [
    "suspended",
    "inactive",
    "disabled",
    "pending",
    "",
    "ACTIVE",
    " active ",
    "archived",
  ];

  it("rejects empty string, inactive, disabled, pending, and unexpected profile statuses", () => {
    for (const badStatus of disallowedStatuses) {
      const userDecision = evaluateActiveUserAccess({
        userId: USER_ID,
        profileAccountStatus: badStatus,
      });
      assert.equal(
        userDecision.allowed,
        false,
        `Expected profileAccountStatus=${JSON.stringify(badStatus)} to be rejected`,
      );
      assert.equal(userDecision.status, 403);
      assert.equal(userDecision.code, "account_suspended");

      const wsDecision = evaluateActiveAccountAndWorkspaceAccess({
        userId: USER_ID,
        profileAccountStatus: badStatus,
        workspaceRecord: {
          id: WS_ACTIVE,
          status: "active",
          owner_user_id: USER_ID,
        },
      });
      assert.equal(wsDecision.allowed, false);
      assert.equal(wsDecision.status, 403);
      assert.equal(wsDecision.code, "account_suspended");
    }
  });

  it("rejects empty string, inactive, disabled, pending, and unexpected workspace statuses independently", () => {
    for (const badStatus of disallowedStatuses) {
      const wsDecision = evaluateActiveAccountAndWorkspaceAccess({
        userId: USER_ID,
        profileAccountStatus: "active",
        workspaceRecord: {
          id: WS_SUSPENDED,
          status: badStatus,
          owner_user_id: USER_ID,
        },
      });
      assert.equal(
        wsDecision.allowed,
        false,
        `Expected workspace.status=${JSON.stringify(badStatus)} to be rejected`,
      );
      assert.equal(wsDecision.status, 403);
      assert.equal(wsDecision.code, "workspace_suspended");

      const searchAuth = filterAuthorizedActiveWorkspaceIds({
        requestedIds: [WS_ACTIVE, WS_SUSPENDED],
        userId: USER_ID,
        profileAccountStatus: "active",
        workspaceRows: [
          { id: WS_ACTIVE, status: "active", owner_user_id: USER_ID },
          { id: WS_SUSPENDED, status: badStatus, owner_user_id: USER_ID },
        ],
        memberWorkspaceIds: new Set([WS_ACTIVE, WS_SUSPENDED]),
      });
      assert.equal(searchAuth.allowed, true);
      assert.deepEqual(searchAuth.workspaceIds, [WS_ACTIVE]);
    }
  });

  it("permits null/undefined status only for pre-016 missing-column backward compatibility", () => {
    const nullProfile = evaluateActiveUserAccess({
      userId: USER_ID,
      profileAccountStatus: null,
    });
    assert.deepEqual(nullProfile, { allowed: true });

    const undefinedWs = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: undefined,
      workspaceRecord: {
        id: WS_ACTIVE,
        status: undefined,
        owner_user_id: USER_ID,
      },
    });
    assert.deepEqual(undefinedWs, { allowed: true });
  });

  it("enforces owner, admin, and inactive membership roles accurately", () => {
    const adminAllowed = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: {
        id: WS_ACTIVE,
        status: "active",
        owner_user_id: OTHER_USER_ID,
      },
      membershipRecord: {
        workspace_id: WS_ACTIVE,
        role: "admin",
        status: "active",
      },
    });
    assert.deepEqual(adminAllowed, { allowed: true });

    const invitedBlocked = evaluateActiveAccountAndWorkspaceAccess({
      userId: USER_ID,
      profileAccountStatus: "active",
      workspaceRecord: {
        id: WS_ACTIVE,
        status: "active",
        owner_user_id: OTHER_USER_ID,
      },
      membershipRecord: {
        workspace_id: WS_ACTIVE,
        role: "member",
        status: "invited",
      },
    });
    assert.equal(invitedBlocked.allowed, false);
    assert.equal(invitedBlocked.status, 403);
    assert.equal(invitedBlocked.code, "membership_inactive");
  });
});

