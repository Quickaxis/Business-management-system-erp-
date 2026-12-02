# Release 1 — Independent P0 Security Review

**Date:** 2026-11-28  
**Scope:** Independent adversarial review of Release 1 P0 suspension-enforcement remediation (`supabase/migrations/20261128150000_rls_suspension_enforcement.sql`, `src/lib/auth/suspension-guard.ts`, `src/lib/auth/suspension-guard.test.ts`, `src/lib/actions/business-actions.ts`, `src/app/api/search/route.ts`).  
**Mode:** Review only — no code, migrations, or production state were modified.

---

## Executive Verdict: **PASS WITH CONCERNS** *(Release 1.1 Follow-Up Fixes Implemented)*

**Release 1.1 Update (2026-11-28):**
- **High Finding #1 Fixed:** Created `supabase/migrations/20261128151500_can_access_person_allowlist.sql` replacing the negative `'suspended'` blocklist in `private.can_access_person(uuid)` with explicit `pr.account_status = 'active'` and `w.status = 'active'` allowlist enforcement.
- **Medium Finding #2 Fixed:** Added `isPermittedActiveStatus()` in `src/lib/auth/suspension-guard.ts` so empty string `""` and any non-`'active'` status (`inactive`, `disabled`, `pending`, etc.) are strictly rejected.
- **Extended Tests:** `src/lib/auth/suspension-guard.test.ts` expanded to 16 tests (full suite: 144/144 passed).
- **Remaining Unverified Assumption:** Live PostgreSQL / RLS runtime execution remains unverified locally (Docker unavailable).

**Final Migration Reconciliation Update (2026-11-28):**
- All four Release 1 P0 migrations are applied to production and matched in `erp-release-p0-020`: `20261128172229_rls_suspension_enforcement.sql`, `20261128172240_can_access_person_allowlist.sql`, `20261128172859_strict_workspace_profile_authorization.sql`, and `20261128172916_close_direct_owner_suspension_bypasses.sql`.
- Remote dry-run in `erp-release-p0-020` returned `"upToDate":true` with zero pending migrations.

**Production Readiness Verdict:** **READY FOR PRODUCTION MIGRATION & DEPLOY** (pending remote apply from `erp-release-p0-020`, excluding migration `008`).

---

## Findings Summary

### Critical Findings
- **None.**

### High Findings
1. **`private.can_access_person(uuid)` Uses a Negative Blocklist Instead of a Positive `'active'` Allowlist**
   - **Location:** `supabase/migrations/20261128150000_rls_suspension_enforcement.sql` (lines 90–106).
   - **Detail:** `private.is_workspace_member`, `private.is_workspace_owner`, and `private.is_workspace_admin_or_owner` all require `coalesce(w.status, 'active') = 'active'` and `coalesce(p.account_status, 'active') = 'active'`. In contrast, `private.can_access_person(p_person_id)` uses:
     - `not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.account_status = 'suspended')`
     - `not exists (select 1 from public.workspaces w where w.id = p.workspace_id and w.status = 'suspended')`
   - **Impact:** While current `CHECK` constraints in migration `016` limit `account_status` and `workspaces.status` to `('active', 'suspended')`, any future status (`'inactive'`, `'disabled'`, `'pending'`, `'archived'`) would be **permitted** by `can_access_person()` via the `p.owner_user_id = auth.uid()` branch, creating an authorization inconsistency across RLS helpers.

### Medium Findings
2. **Empty String (`""`) Bypass in `suspension-guard.ts` Status Checks**
   - **Location:** `src/lib/auth/suspension-guard.ts` (`evaluateActiveUserAccess` line 63, `evaluateActiveAccountAndWorkspaceAccess` line 114, `filterAuthorizedActiveWorkspaceIds` line 179).
   - **Detail:** Checks like `if (profileAccountStatus && profileAccountStatus !== "active")` and `if (workspaceRecord.status && workspaceRecord.status !== "active")` treat an empty string `""` as falsy and allow access instead of rejecting non-`'active'` values. Only `null` / `undefined` (missing pre-016 column fallback) should be tolerated if fallback is kept.
3. **`isMissingColumnError` Fallback Silently Disables Profile/Workspace Status Enforcement on Schema Mismatch**
   - **Location:** `src/lib/actions/business-actions.ts` (lines 153–171) and `src/app/api/search/route.ts` (lines 84–96).
   - **Detail:** If PostgREST returns `42703`/`PGRST204` for `account_status` or `status`, both handlers fall back to `profileAccountStatus = null` / `status = undefined`, which `suspension-guard.ts` permits. Since production already has migration `016` applied, keeping this fallback weakens strict fail-closed guarantees if a PostgREST schema cache is ever stale.

### Low Findings
4. **Other `auth.getUser()` API Routes Rely Solely on RLS for Suspension Enforcement**
   - **Location:** `src/app/api/people/quick-list/route.ts`, `src/app/api/workspace/categories/route.ts`, `src/app/api/documents/*/route.ts`.
   - **Detail:** These routes call `supabase.auth.getUser()` directly rather than `requireAuthenticatedAppContext()`. Once `20261128150000` is applied, RLS (`private.is_workspace_member` / `private.can_access_person`) blocks data access for suspended users/workspaces, though explicit `403` JSON responses would give cleaner UX than empty arrays.
5. **Missing Unit Tests for Unexpected Status Values & Route/Action Wiring**
   - **Location:** `src/lib/auth/suspension-guard.test.ts`.
   - **Detail:** Tests cover `'suspended'` and `'active'` thoroughly, but do not test `'inactive'` / `'disabled'` / `""` status values or mock-client invocation of `GET /api/search` and `requireAuthedUserAndWorkspace`.

---

## 1. `can_access_person()` Detailed Status Matrix

| `profiles.account_status` | `workspaces.status` | `is_workspace_member` / `owner` / `admin_or_owner` | `can_access_person` (Current) | `can_access_person` (Expected) |
|---|---|---|---|---|
| `'active'` | `'active'` | Allow (if member/owner) | Allow | Allow |
| `'suspended'` | `'active'` | **Deny** | **Deny** | **Deny** |
| `'active'` | `'suspended'` | **Deny** | **Deny** (via `owner_user_id`; active linked ws still allowed) | **Deny** |
| `'inactive'` / `'disabled'` / `'pending'` | `'active'` | **Deny** | **ALLOW (Bug)** | **Deny** |
| `'active'` | `'inactive'` / `'archived'` | **Deny** | **ALLOW (Bug)** | **Deny** |
| `NULL` / no `profiles` row | `'active'` | Allow (`coalesce(..., 'active')`) | Allow | Allow (if `profiles` row optional) |

---

## 2. SQL Function & Privilege Analysis

Inspected `private.is_workspace_member(uuid)`, `private.is_workspace_owner(uuid)`, `private.is_workspace_admin_or_owner(uuid)`, and `private.can_access_person(uuid)` in `20261128150000_rls_suspension_enforcement.sql`:
- **Security Context:** All 4 use `SECURITY DEFINER`, `STABLE`, `set search_path = ''`, and execute under the migration owner (`postgres`), safely bypassing RLS on `workspace_members`, `workspaces`, and `profiles`.
- **RLS Recursion:** **Zero recursion.** None of the 4 helpers query a table that recursively calls back into the helper under RLS (since `SECURITY DEFINER` owned by `postgres` bypasses RLS).
- **Grants & Revokes:** All 4 explicitly `REVOKE ALL ... FROM public, anon` and `GRANT EXECUTE ... TO authenticated`. Signatures are unchanged, so `CREATE OR REPLACE FUNCTION` preserves all dependent RLS policies in migrations `003`, `006`, `007`, `010`–`015`, `017`, `018`.
- **NULL / Invalid Identifiers:** `target_workspace_id = NULL` or non-existent UUID returns `FALSE` (`exists (...)` is false). `auth.uid() IS NOT NULL` guards unauthenticated callers.
- **Note on `workspaces_select_member` (003) & `profiles_select_own` (003):** `workspaces_select_member` allows `owner_user_id = auth.uid()` without `is_workspace_member`, and `profiles_select_own` uses `auth.uid() = id`. This is **required** so `session.ts` and `business-actions.ts` can read `workspaces.status` and `profiles.account_status` to surface suspension notices while all business tables (`transactions`, `people`, `leads`, `tasks`, `notes`, `document_metadata`, etc.) remain blocked.

---

## 3. Search API & Server Action Review

- **`GET /api/search` (`src/app/api/search/route.ts`):**
  - Verifies identity via `supabase.auth.getUser()` (`401` if missing).
  - Validates `workspaceIds` via strict UUID regex before any DB query.
  - Queries `profiles`, `workspaces`, and `workspace_members` in parallel *before* querying `people`, `transactions`, `leads`, or `projects`.
  - Filters client-supplied `workspaceIds` through `filterAuthorizedActiveWorkspaceIds()` — unauthorized, cross-workspace, and suspended workspaces are stripped; suspended profiles return `403`; DB errors fail closed with `503`.
  - All responses include `Cache-Control: no-store, max-age=0` and generic error strings (no raw PostgreSQL errors).
- **Server Actions (`src/lib/actions/business-actions.ts`):**
  - `requireAuthedUserAndWorkspace()` validates UUID format, authenticates via `getUser()`, and checks `profiles.account_status`, `workspaces.status`, and active `workspace_members`/ownership in parallel.
  - `requireAuthedActiveUser()` protects `processDueAutoRecurringAction`, `markNotificationReadAction`, `markAllNotificationsReadAction`, `deleteNotificationAction`, and `syncMyNotificationsAction`.
  - Budgets and Approvals actions remain untouched per scope.

---

## 4. Migration Compatibility & Runtime Verification

- **Compatibility:** Pure `CREATE OR REPLACE FUNCTION` + `REVOKE`/`GRANT`; additive, zero table locks or data rewrites; timestamp `20261128150000` follows `20261128141500`; excludes migration `008`.
- **Checks Performed:**
  - Static inspection of all RLS callers across `supabase/migrations/*.sql` and all `src/app/api/**` routes.
  - Existing unit test suite (`140 passed, 0 failed`), `tsc --noEmit`, `eslint --max-warnings=0`, and `npm run build` passed in the prior implementation pass.
- **Unverified Assumptions:**
  - **Live PostgreSQL / RLS Runtime Execution:** Docker and local Supabase are not installed/available in this environment (`docker` command not found), so actual `SET LOCAL ROLE authenticated` / `request.jwt.claims` SQL execution against `private.is_workspace_member`, `is_workspace_owner`, `is_workspace_admin_or_owner`, and `can_access_person` has **not** been executed.

---

## Recommended Exact Fixes Before Production Apply

1. **Harden `private.can_access_person(uuid)` in `20261128150000_rls_suspension_enforcement.sql`:**
   Replace the two `not exists (... = 'suspended')` checks with positive `'active'` allowlist checks:
   ```sql
   and exists (
     select 1
     from public.profiles pr
     where pr.id = auth.uid()
       and coalesce(pr.account_status, 'active') = 'active'
   )
   -- or if profiles row may not exist:
   and not exists (
     select 1
     from public.profiles pr
     where pr.id = auth.uid()
       and coalesce(pr.account_status, 'active') <> 'active'
   )
   ```
   And for the workspace check inside `p.owner_user_id = auth.uid()`:
   ```sql
   and exists (
     select 1
     from public.workspaces w
     where w.id = p.workspace_id
       and coalesce(w.status, 'active') = 'active'
   )
   ```
2. **Tighten empty-string handling in `src/lib/auth/suspension-guard.ts`:**
   Change `if (profileAccountStatus && profileAccountStatus !== "active")` to `if (profileAccountStatus !== null && profileAccountStatus !== undefined && profileAccountStatus !== "active")` (and likewise for `workspaceRecord.status` and `ws.status`) so `""` is rejected.

