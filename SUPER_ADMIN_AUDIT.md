# Platform Super Admin Audit Report

**Date:** 2026-11-28  
**Scope:** Full-stack audit of the Platform Super Admin control plane (database schema, RLS, triggers, RPCs, server auth, server actions, API routes, UI, navigation, and unit tests).  
**Status:** Audit-only pass (no code or database changes applied).

---

## 1. Files Inspected

| Layer | File |
|---|---|
| Database Migration | `supabase/migrations/20261128000016_platform_super_admin.sql` |
| Core RLS Helpers | `supabase/migrations/20261126000003_rls_and_grants.sql` |
| Auth & Session Gates | `src/lib/auth/super-admin.ts`, `src/lib/auth/session.ts` |
| Business Actions Auth | `src/lib/actions/business-actions.ts` |
| Super Admin Actions | `src/lib/actions/super-admin-actions.ts` |
| Data Queries | `src/lib/data/super-admin-queries.ts` |
| Domain Utils & Tests | `src/lib/super-admin/super-admin-utils.ts`, `src/lib/super-admin/super-admin-utils.test.ts` |
| API Routes | `src/app/api/super-admin/health/route.ts`, `src/app/api/search/route.ts` |
| App Router Pages & Shell | `src/app/super-admin/layout.tsx`, `src/app/super-admin/page.tsx`, `src/app/(app)/layout.tsx`, `src/app/(auth)/auth/error/page.tsx` |
| UI Components | `src/components/super-admin/super-admin-shell.tsx`, `src/components/super-admin/super-admin-dashboard.tsx`, `src/components/layout/top-bar.tsx` |

---

## 2. Existing & Working Features

### Identity, Authorization & Tenant Isolation
- **Dedicated Admin Table:** `public.platform_admins` is completely separate from `public.workspace_members`. Workspace ownership or admin roles never grant platform privileges.
- **Authoritative Verification:**
  - Database: `private.is_platform_super_admin()` checks `auth.uid() IS NOT NULL`, `platform_admins.role = 'super_admin'`, `platform_admins.status = 'active'`, and `profiles.account_status = 'active'`.
  - Server Components: `requirePlatformSuperAdminPageContext()` redirects unauthenticated callers to `/login?next=/super-admin` and returns `authorized: false` for non-super-admins (`src/app/super-admin/layout.tsx` renders `403 · Platform Control Restricted`; `src/app/super-admin/page.tsx` returns `null` before querying data).
  - Server Actions & API: `requirePlatformSuperAdminMutation("action" | "api")` gates all 4 mutations in `src/lib/actions/super-admin-actions.ts` and `GET /api/super-admin/health` (failing closed with `401`/`403`/`503` and `Cache-Control: private, no-store, max-age=0`).
  - Navigation: `isCurrentUserPlatformSuperAdmin()` in `src/app/(app)/layout.tsx` only controls the `Platform Control` dropdown shortcut in `src/components/layout/top-bar.tsx`; it is not relied upon for security.
- **Out-of-Band Bootstrap:** `public.bootstrap_first_platform_admin()` is restricted to `service_role` / SQL Editor (`auth.uid() IS NOT NULL` rejected), uses advisory lock `904216001`, and permanently blocks once any row exists in `platform_admins`.

### Triggers, RLS & Audit Logging
- **Anti-Escalation Triggers:**
  - `guard_platform_admins_integrity()` blocks direct writes outside `business_os.managing_platform_admin = 'on'` and prevents revoking/deleting the last active Super Admin.
  - `guard_profile_status_write()` and `handle_workspace_updated()` block normal users/workspace owners from modifying `profiles.account_status` or `workspaces.status`.
  - `guard_platform_audit_immutable()` enforces strict append-only immutability on `platform_audit_logs` (blocks `UPDATE` and `DELETE`).
- **RLS Policies:** `platform_admins` and `platform_audit_logs` have `SELECT`-only grants for `authenticated`, with zero client `INSERT`/`UPDATE`/`DELETE` permissions.
- **Privacy Boundary:** All platform RPCs (`platform_get_overview_metrics`, `platform_list_workspaces`, `platform_list_users`, `platform_list_admins`, `platform_get_system_health`) return operational metadata only — zero customer transactions, balances, notes, or document contents. `sanitizePlatformAuditMetadata()` strips sensitive keys.

### Dashboard & Operational Controls
- **Overview Tab:** Displays user/workspace/membership/admin counts, 14-day IST signup & workspace creation bar charts, recent audit events, and system health summary.
- **Workspaces Tab:** Lists workspaces with search, status/type filters, Metadata modal, and Suspend/Reactivate confirmation modal (requires 3–500 char reason + explicit confirmation checkbox).
- **Users Tab:** Lists users with search, status/admin filters, workspace membership badges, self-protection, active-admin protection, and Suspend/Reactivate modal (updates `profiles.account_status` and optionally syncs Supabase Auth `ban_duration` when `SUPABASE_SERVICE_ROLE_KEY` is present).
- **Administrators Tab:** Lists active/revoked platform admins, supports granting by registered email and revoking with last-admin protection.
- **Platform Audit Tab:** Searchable, target-filtered append-only audit trail.
- **System Health Tab:** Live PostgreSQL latency/size/migration count, Node runtime & env readiness (`CRON_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL`), Storage provider connectivity & cleanup backlog, and recurring/notification/approval backlogs with live `Re-check Live` polling.

---

## 3. Broken Features, Security Weaknesses & Concerns

### P0 — Critical Security & Enforcement Gaps

1. **Core Table RLS Does Not Enforce Workspace or User Suspension**
   - **Location:** `supabase/migrations/20261126000003_rls_and_grants.sql` (`private.is_workspace_member`, `private.is_workspace_owner`), `src/lib/actions/business-actions.ts` (`requireAuthedUserAndWorkspace`), `src/app/api/search/route.ts`.
   - **Detail:**
     - `private.is_workspace_member()` and `private.is_workspace_owner()` only check `workspace_members.status = 'active'` and `workspaces.owner_user_id`. They do **not** check `workspaces.status = 'active'` or `profiles.account_status = 'active'`.
     - `requireAuthedUserAndWorkspace()` in `src/lib/actions/business-actions.ts` checks `workspaces.status === 'suspended'`, **but does not check `profiles.account_status === 'suspended'`**. If a user is suspended while holding a valid JWT (up to 1 hour expiry, or indefinitely if `SUPABASE_SERVICE_ROLE_KEY` is unavailable for Auth ban sync), they can still execute Server Actions.
     - `GET /api/search` (`src/app/api/search/route.ts`) calls `supabase.auth.getUser()` directly and queries `people`, `transactions`, `leads`, and `projects` using client-supplied `?workspaceIds=...` without checking `workspaces.status` or `profiles.account_status`.
   - **Impact:** A suspended user (with an active JWT) or a member querying a suspended workspace directly via `/api/search`, Server Actions, or PostgREST can bypass UI/session suspension gates.

### P1 — High-Priority Security & Telemetry Bugs

2. **`getPlatformSystemHealthSnapshot()` Probes Storage Before Checking Authorization**
   - **Location:** `src/lib/data/super-admin-queries.ts` (lines 51–96).
   - **Detail:** `verifyActiveStorageHealth()` is awaited *before* `if (!ctx.authorized)`. Although `super-admin/page.tsx` and `/api/super-admin/health/route.ts` guard before calling it, the function itself runs storage checks and populates runtime/env booleans (`storageProvider`, `storageBucketId`, `cronSecretConfigured`, `serviceRoleConfigured`, `siteUrlConfigured`, `nodeVersion`, `uptimeSeconds`) in its unauthorized return object.
   - **Fix:** Return immediately when `!ctx.authorized` before calling `verifyActiveStorageHealth()`, and omit runtime/env/storage fields when unauthorized.

3. **`platform_get_system_health()` Counts Suspended Workspaces in `recurring_due_backlog`**
   - **Location:** `supabase/migrations/20261128000016_platform_super_admin.sql` (lines 1019–1026).
   - **Detail:** Migration `20261128141500` excludes suspended workspaces from recurring cron execution, but `platform_get_system_health()` still counts due schedules in suspended workspaces. This causes `recurring_due_backlog` to report permanently "due" items that will never be processed.
   - **Fix:** Join `public.workspaces w on w.id = rs.workspace_id` and filter `coalesce(w.status, 'active') = 'active'` in `platform_get_system_health()`. (Also update `pending_approvals_backlog` when Approvals is removed.)

### P2 — Missing Functionality, Scalability & Reliability

4. **Hardcoded `LIMIT 500` / `LIMIT 200` Without Server-Side Pagination or Search**
   - **Location:** `platform_list_workspaces()` (`limit 500`), `platform_list_users()` (`limit 500`), `super-admin-queries.ts` (`platform_audit_logs` `.limit(200)`).
   - **Detail:** All filtering in `SuperAdminDashboard` is client-side on the truncated slice. Once workspaces or users exceed 500 (or audit logs exceed 200), older records are silently unreachable.
   - **Fix:** Add server-side search/filter/pagination parameters (`p_limit`, `p_offset`, `p_search`, `p_status`) or cursor pagination to the RPCs and audit log query.

5. **Missing Per-Workspace Storage Usage & Detailed Workspace Member Inspection**
   - **Location:** `platform_list_workspaces()`, `SuperAdminDashboard` Workspace Metadata dialog.
   - **Detail:** Storage telemetry is global-only (`storagePendingCleanupsCount` + bucket reachability). Operators cannot see per-workspace document counts or storage bytes (from `document_metadata`), nor can they inspect the member list/roles inside the Workspace Metadata modal (they have to cross-reference the Users tab).
   - **Fix:** Add non-financial aggregate columns (`document_count`, `storage_bytes`, `last_activity_at`) to `platform_list_workspaces()` or a `platform_get_workspace_details(p_workspace_id)` RPC that also returns active/invited `workspace_members` metadata.

6. **Missing Route-Level `error.tsx` Boundary for `/super-admin`**
   - **Location:** `src/app/super-admin/`
   - **Detail:** `layout.tsx` and `page.tsx` wrap content in `Suspense`, but there is no `src/app/super-admin/error.tsx` to catch unexpected Server Component rendering errors cleanly within the dark-slate Super Admin shell.

### P3 — UI/UX & Polish

7. **Audit Log `metadata` Is Sanitized & Fetched but Never Rendered**
   - **Location:** `src/components/super-admin/super-admin-dashboard.tsx` (lines 1074–1101).
   - **Detail:** `log.metadata` (e.g., `previous_status`, `next_status`, `self_revoked`, `workspace_type`) is returned by `getSuperAdminControlPlaneData()` and sanitized, but not displayed in the Audit Trail UI.

8. **Duplicate Navigation Tabs on Desktop & Stale Action Banner**
   - **Location:** `src/components/super-admin/super-admin-dashboard.tsx` (lines 410–434, 450–466).
   - **Detail:** The inline tab bar in `SuperAdminDashboard` duplicates the `SuperAdminShell` left sidebar on `lg:` viewports. Additionally, `banner` state persists across tab switches until another action is submitted.

---

## 4. Prioritized Remediation Plan

### Release 1 — P0 Security Remediation *(Implemented Locally, Pending Migration Apply & Deploy)*
- **P0-1 Fixed (Release 1 + 1.1):** Created forward migrations `supabase/migrations/20261128150000_rls_suspension_enforcement.sql` and `supabase/migrations/20261128151500_can_access_person_allowlist.sql` hardening `private.is_workspace_member(uuid)`, `private.is_workspace_owner(uuid)`, `private.is_workspace_admin_or_owner(uuid)`, and `private.can_access_person(uuid)` to enforce explicit `workspaces.status = 'active'` and `profiles.account_status = 'active'` allowlists without RLS recursion.
- **P0-2 Fixed (Release 1 + 1.1):** Created `src/lib/auth/suspension-guard.ts` (`isPermittedActiveStatus` rejects empty strings and all non-`'active'` statuses) and hardened `requireAuthedUserAndWorkspace()` and `requireAuthedActiveUser()` in `src/lib/actions/business-actions.ts`.
- **P0-3 Fixed:** Hardened `GET /api/search` (`src/app/api/search/route.ts`) using `filterAuthorizedActiveWorkspaceIds()` with fail-closed `401`/`403`/`503` responses and `Cache-Control: no-store, max-age=0`.
- **Tests:** `src/lib/auth/suspension-guard.test.ts` (16 tests; full suite: 144 passed, 0 failed).
- **Remaining Risks:** Migrations `20261128150000` and `20261128151500` are not yet applied to production (`putvhowtkzsiunazkseh`); live PostgreSQL RLS runtime execution remains unverified locally (Docker unavailable); P1–P3 items below remain open.

### Release 2 — P1 Remediation *(Implemented in `erp-release-p1-021`, Pending Migration Apply & Deploy)*
- **P1-1 Fixed:** Added `createRedactedPlatformSystemHealthSnapshot()` and `executeAuthorizedPlatformHealthCheck()` in `src/lib/super-admin/super-admin-utils.ts` and updated `getPlatformSystemHealthSnapshot()` + `getSuperAdminControlPlaneData()` in `src/lib/data/super-admin-queries.ts` so Platform Super Admin authorization is verified *before* `verifyActiveStorageHealth()` or any runtime/env metadata is populated.
- **P1-2 Fixed:** Created migration `supabase/migrations/20261128174023_exclude_suspended_workspaces_from_health_backlog.sql` updating `public.platform_get_system_health()` to join `public.workspaces w on w.id = rs.workspace_id` and filter `w.status = 'active'` inside `recurring_due_backlog`.
- **Tests:** 5 new P1 tests added to `src/lib/super-admin/super-admin-utils.test.ts` (152 total tests).

### Release 3 — P2 Improvements *(Implemented in `erp-release-p2-022`, Pending Migration Apply & Deploy)*
- **P2-1 Fixed:** Added `platform_list_workspaces_page`, `platform_list_users_page`, and `platform_list_audit_logs_page` RPCs (`20261128180050_platform_super_admin_p2_controls.sql`), `GET /api/super-admin/directory`, and `PaginationBar` UI controls with clamped page sizes (`1..100`), deterministic ordering, and escaped `ILIKE` search.
- **P2-2 Fixed:** Added per-workspace active `document_metadata` aggregation (`document_count`, `storage_bytes`, excluding `deleted_at is not null`) with partial index `document_metadata_ws_active_size_idx` and zero object paths/filenames/URLs exposed.
- **P2-3 Fixed:** Added `platform_list_workspace_members(p_workspace_id, p_page, p_page_size)` and integrated paginated Workspace Member listing into the Workspace Metadata & Members modal.
- **P2-4 Fixed:** Added `src/app/super-admin/error.tsx` client error boundary with `reset()` retry button and zero stack/DB/secret leakage.
- **Tests:** 4 new P2 test cases added to `src/lib/super-admin/super-admin-utils.test.ts` (156 total tests).

| Priority | Item | Status / Recommended Fix |
|---|---|---|
| **P0** | Enforce `profiles.account_status = 'active'` in `requireAuthedUserAndWorkspace()` | Query `profiles.account_status` in `src/lib/actions/business-actions.ts` and throw if `'suspended'`. |
| **P0** | Enforce workspace & user status in `/api/search` | Validate `profiles.account_status` and filter `requestedIds` against active non-suspended workspaces in `src/app/api/search/route.ts` (or use `requireAuthenticatedAppContext()`). |
| **P0** | Enforce `workspaces.status = 'active'` and `profiles.account_status = 'active'` in RLS helpers | Update `private.is_workspace_member()` and `private.is_workspace_owner()` in a dedicated forward migration (and verify `workspaces_select` / `profiles_select` still allow `session.ts` and `super-admin.ts` to read status). |
| **P1** | Early-return in `getPlatformSystemHealthSnapshot()` when `!ctx.authorized` | Move `if (!ctx.authorized)` above `verifyActiveStorageHealth()` and return empty/redacted runtime fields. |
| **P1** | Exclude suspended workspaces from `recurring_due_backlog` in `platform_get_system_health()` | Join `public.workspaces` in `platform_get_system_health()` with `coalesce(w.status, 'active') = 'active'`. |
| **P2** | Add `platform_get_workspace_details()` RPC & per-workspace storage/member stats | Show workspace members (name, email, role, status) and document count / storage bytes in the Workspace Metadata modal. |
| **P2** | Add pagination & server-side search to Workspaces, Users, and Audit Logs | Support `p_limit` / `p_offset` / `p_search` in platform RPCs and audit log queries. |
| **P2** | Add `src/app/super-admin/error.tsx` | Provide a dark-slate error boundary with retry & return-to-app actions. |
| **P3** | Render sanitized `log.metadata` pills in Audit Trail & auto-clear banners on tab change | Display `previous_status -> next_status` badges and clear `banner` when `activeTab` changes. |

