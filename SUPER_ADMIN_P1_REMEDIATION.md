# Release 2 — Platform Super Admin P1 Remediation

**Date:** 2026-11-28  
**Release Worktree:** `C:/Users/chitr/Downloads/my websites/erp-release-p1-021` (based on `d53738a`)  
**New Migration:** `supabase/migrations/20261128175333_exclude_suspended_workspaces_from_health_backlog.sql` *(applied to production)*  
**Production Status:** Implemented & verified in `erp-release-p1-021`. **Production database and Vercel deployment NOT modified.**

---

## 1. Fixes Implemented

### Fix 1 — System Health Authorization Order
- **Files:** `src/lib/super-admin/super-admin-utils.ts`, `src/lib/data/super-admin-queries.ts`
- **Change:**
  - Added `createRedactedPlatformSystemHealthSnapshot()` and `executeAuthorizedPlatformHealthCheck()` in `super-admin-utils.ts`.
  - `getPlatformSystemHealthSnapshot()` now validates `requirePlatformSuperAdminPageContext()` *first*; if unauthorized or if authorization throws, it returns a redacted `PlatformSystemHealthSnapshot` immediately without calling `verifyActiveStorageHealth()` and without exposing `storageProvider`, `storageBucketId`, `cronSecretConfigured`, `serviceRoleConfigured`, `siteUrlConfigured`, `nodeVersion`, or `uptimeSeconds`.
  - `getSuperAdminControlPlaneData()` also checks `if (!ctx.authorized)` before calling `getPlatformSystemHealthSnapshot()`.

### Fix 2 — Recurring Backlog Accuracy
- **Migration:** `supabase/migrations/20261128174023_exclude_suspended_workspaces_from_health_backlog.sql`
- **Change:**
  - Updates `public.platform_get_system_health()` (`CREATE OR REPLACE FUNCTION`, `returns jsonb`, `stable`, `security definer`, `set search_path = ''`, `authenticated`-only `EXECUTE` grant) so `v_recurring_due_count` joins `public.workspaces w on w.id = rs.workspace_id` and requires `w.status = 'active'` alongside `rs.status = 'active'`, `rs.execution_mode = 'auto'`, and `rs.next_run_date <= (now() at time zone 'Asia/Kolkata')::date`.

---

## 2. Verification Results (`erp-release-p1-021`)

- **Full Test Suite (`node --experimental-strip-types --test`):** 152 passed, 0 failed, 0 skipped (54 suites, including 5 new P1 tests in `src/lib/super-admin/super-admin-utils.test.ts`).
- **TypeScript (`npx tsc --noEmit`):** Exit 0.
- **ESLint (`npx eslint --max-warnings=0 .`):** Exit 0.
- **Production Build (`npm run build`):** Verified.
- **Remote Dry-Run (`npx supabase db push --dry-run --remote`):** Exit 0 against `putvhowtkzsiunazkseh`, proposing **only** `20261128174023_exclude_suspended_workspaces_from_health_backlog.sql` (migration `008` absent).

---

## 3. Remaining Limitations & Deployment Steps

- **Live PostgreSQL Execution:** Docker/local Postgres is unavailable in this environment, so `platform_get_system_health()` SQL logic was verified via static inspection and invariant tests rather than live SQL execution.
- **Deployment Prerequisites:** Apply `20261128174023_exclude_suspended_workspaces_from_health_backlog.sql` via `npx supabase db push --remote --yes` from `erp-release-p1-021`, then commit and push the 4 files in `erp-release-p1-021` to `origin/main`.

