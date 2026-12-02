# Release 1, 1.1 & 1.2 — Platform Super Admin P0 Security Remediation

**Date:** 2026-11-28  
**Target Migrations (Reconciled in `erp-release-p0-020` & Applied to Production):**  
- `supabase/migrations/20261128172229_rls_suspension_enforcement.sql` *(applied)*  
- `supabase/migrations/20261128172240_can_access_person_allowlist.sql` *(applied)*  
- `supabase/migrations/20261128172859_strict_workspace_profile_authorization.sql` *(applied)*  
- `supabase/migrations/20261128172916_close_direct_owner_suspension_bypasses.sql` *(applied)*  
**Production Status:** All four Release 1 P0 migrations applied to production (`putvhowtkzsiunazkseh`). Application code commit/push/deploy pending.

---

## Executive Summary

This release closes the P0 suspension-enforcement gaps identified in `SUPER_ADMIN_AUDIT.md`. Previously, workspace and profile suspension were enforced primarily at session/layout load (`src/lib/auth/session.ts`) and workspace-status checks in `business-actions.ts`, leaving core PostgreSQL RLS helpers, user-scoped actions, and `GET /api/search` vulnerable to stale JWTs or direct workspace ID requests.

All three layers now enforce authoritative `profiles.account_status = 'active'`, `workspaces.status = 'active'`, and active `workspace_members` checks, failing closed on errors.

---

## Vulnerabilities Fixed

1. **Core RLS Helpers Bypassed Suspension:** `private.is_workspace_member(uuid)`, `private.is_workspace_owner(uuid)`, `private.is_workspace_admin_or_owner(uuid)`, and `private.can_access_person(uuid)` did not check `workspaces.status` or `profiles.account_status`.
2. **Server Actions Lacked Profile Suspension & Membership Checks:** `requireAuthedUserAndWorkspace()` checked `workspaces.status` but did not check `profiles.account_status` or `workspace_members.status`, and user-scoped recurring/notification actions called `supabase.auth.getUser()` without checking `profiles.account_status`.
3. **Search API Accepted Unvalidated / Suspended Workspace IDs:** `GET /api/search` did not verify `profiles.account_status`, `workspaces.status`, or active membership before querying `people`, `transactions`, `leads`, and `projects`.

---

## Technical Changes

| File | Change |
|---|---|
| `supabase/migrations/20261128150000_rls_suspension_enforcement.sql` | Forward-only `CREATE OR REPLACE FUNCTION` hardening `private.is_workspace_member`, `private.is_workspace_owner`, `private.is_workspace_admin_or_owner`, and `private.can_access_person` with `workspaces.status = 'active'` and `profiles.account_status = 'active'`. Preserves `SECURITY DEFINER`, `set search_path = ''`, and `authenticated`-only grants. |
| `supabase/migrations/20261128151500_can_access_person_allowlist.sql` | Release 1.1 follow-up replacing negative `'suspended'` blocklist in `private.can_access_person(uuid)` with explicit `pr.account_status = 'active'` and `w.status = 'active'` allowlist checks. |
| `supabase/migrations/20261128153000_strict_workspace_profile_authorization.sql` | Release 1.2 follow-up replacing `LEFT JOIN public.profiles` + `COALESCE` in `is_workspace_member`, `is_workspace_owner`, and `is_workspace_admin_or_owner` with strict `JOIN public.profiles p ON p.id = wm.user_id` and `w.status = 'active' AND p.account_status = 'active'`. |
| `src/lib/auth/suspension-guard.ts` | Shared fail-closed evaluation helpers (`isPermittedActiveStatus`, `evaluateActiveUserAccess`, `evaluateActiveAccountAndWorkspaceAccess`, `filterAuthorizedActiveWorkspaceIds`) rejecting empty strings and all non-`'active'` statuses. |
| `src/lib/actions/business-actions.ts` | Hardened `requireAuthedUserAndWorkspace()` (UUID check + parallel profile/workspace/membership validation) and added `requireAuthedActiveUser()` for recurring/notification actions. Budgets and Approvals actions untouched. |
| `src/app/api/search/route.ts` | Enforces `filterAuthorizedActiveWorkspaceIds()` with `401`/`403`/`503` fail-closed responses and `Cache-Control: no-store, max-age=0`. |
| `src/lib/auth/suspension-guard.test.ts` | 18 security regression tests covering profile suspension, workspace suspension, missing-profile/SQL invariants, empty-string & unexpected statuses (`inactive`, `disabled`, `pending`), membership/cross-workspace isolation, and fail-closed DB error handling. |

---

## Migration Review

- **Additive & Non-Destructive:** Contains only `CREATE OR REPLACE FUNCTION` and `REVOKE`/`GRANT` statements; zero table/column/data changes.
- **No Recursion:** All 4 helpers are `SECURITY DEFINER` with `set search_path = ''`, querying `workspace_members`, `workspaces`, and `profiles` directly without triggering RLS recursion.
- **Compatibility:** `workspaces_select_member` (`owner_user_id = auth.uid() or private.is_workspace_member(id)`) and `profiles_select_own` (`auth.uid() = id`) continue to allow `session.ts` and `business-actions.ts` to read `status` / `account_status` and display explicit suspension messages.
- **Migration `008` Excluded:** No dependency on `20261128000008_friend_role_and_custom_categories.sql`.

---

## Tests & Verification Results

- **Full Unit Test Suite (`node --experimental-strip-types --test`):** 146 passed, 0 failed, 0 skipped (53 suites, including 18 tests in `src/lib/auth/suspension-guard.test.ts`).
- **TypeScript (`npx tsc --noEmit`):** Exit 0.
- **ESLint (`npx eslint --max-warnings=0 .`):** Exit 0.
- **Production Build (`npm run build`):** Exit 0 (Next.js 16.4.6 Turbopack, 54/54 routes in `erp-release-p0-020`).
- **Remote Dry-Run (`npx supabase db push --dry-run --remote`):** Exit 0, proposing only `20261128150000`, `20261128151500`, and `20261128153000`.
- **Live PostgreSQL Runtime Limitation:** Docker / local Postgres is not available in this environment, so live SQL RLS execution (`SET LOCAL ROLE authenticated`) was not run; SQL behavior is verified by static inspection and invariant tests.

---

## Remaining Concerns

- P1–P3 items in `SUPER_ADMIN_AUDIT.md` (health snapshot early-return before storage probe, excluding suspended workspaces from `recurring_due_backlog`, pagination beyond 500 records, workspace member/storage details modal, `/super-admin/error.tsx`).
- Migration `20261128150000_rls_suspension_enforcement.sql` must be applied to production (`putvhowtkzsiunazkseh`) from a clean release worktree (excluding migration `008`) before or alongside deploying the app changes.

---

## Deployment Steps (When Authorized)

1. Prepare a clean release worktree from `origin/main` (`0b26f0a`) containing only the Release 1 files (never include migration `008`).
2. Run `npx supabase db push --dry-run --remote` and confirm only `20261128150000_rls_suspension_enforcement.sql` is proposed.
3. Apply migration: `npx supabase db push --remote --yes`.
4. Commit and push to `origin/main`, then verify Vercel deployment and `/api/search` + business action behavior.

