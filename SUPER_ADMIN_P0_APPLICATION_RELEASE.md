# Release 1 — Super Admin P0 Application Deployment Preparation

**Date:** 2026-11-28  
**Release Worktree:** `C:/Users/chitr/Downloads/my websites/erp-release-p0-020` (detached at `0b26f0a`)  
**Target Branch:** `origin/main`  
**Status:** **READY FOR PRODUCTION DEPLOYMENT** *(not yet committed, pushed, or deployed)*

---

## 1. Files Included in Release

### Application Code & Tests (4 files)
| File | Status | Purpose |
|---|---|---|
| `src/lib/auth/suspension-guard.ts` | New | Shared fail-closed `active` profile/workspace/membership evaluators (`isPermittedActiveStatus`, `evaluateActiveUserAccess`, `evaluateActiveAccountAndWorkspaceAccess`, `filterAuthorizedActiveWorkspaceIds`). |
| `src/lib/auth/suspension-guard.test.ts` | New | 19 security regression tests covering profile/workspace suspension, empty-string & unexpected statuses, membership/cross-workspace isolation, fail-closed DB errors, and SQL/route invariants. |
| `src/lib/actions/business-actions.ts` | Modified | Hardened `requireAuthedUserAndWorkspace()` (UUID check + parallel profile/workspace/membership checks) and added `requireAuthedActiveUser()` to recurring & notification actions. Budgets and Approvals actions untouched. |
| `src/app/api/search/route.ts` | Modified | Enforces `filterAuthorizedActiveWorkspaceIds()` with fail-closed `401`/`403`/`503` responses and `Cache-Control: no-store, max-age=0`. |

### Reconciled Production Migrations (4 files — already applied to production `putvhowtkzsiunazkseh`)
- `supabase/migrations/20261128172229_rls_suspension_enforcement.sql`
- `supabase/migrations/20261128172240_can_access_person_allowlist.sql`
- `supabase/migrations/20261128172859_strict_workspace_profile_authorization.sql`
- `supabase/migrations/20261128172916_close_direct_owner_suspension_bypasses.sql`

*Migration `008` (`20261128000008_friend_role_and_custom_categories.sql`) is absent and excluded.*  
*No `.env` files, secrets, or unrelated ERP modules were modified.*

---

## 2. Security Changes Summary

- **Server Actions (`business-actions.ts`):** Rejects suspended, inactive, disabled, pending, or empty-string `profiles.account_status` and `workspaces.status`, plus non-active `workspace_members`, failing closed (`503` equivalent error) if status verification fails.
- **Search API (`GET /api/search`):** Validates `user` server-side, checks `profiles.account_status`, filters client-supplied `?workspaceIds=` against active, authorized workspaces, returns `403` for non-active profiles, `503` on DB errors, and sets `Cache-Control: no-store, max-age=0`.

---

## 3. Verification Results (Executed in `erp-release-p0-020`)

| Check | Result |
|---|---|
| `node --experimental-strip-types --test` | **147 passed, 0 failed, 0 skipped** (53 suites) |
| `npx tsc --noEmit` | **Exit 0** |
| `npx eslint --max-warnings=0 .` | **Exit 0** |
| `npm run build` | **Exit 0** (Next.js 16.4.6 Turbopack, 54/54 routes) |
| `npx supabase db push --dry-run --remote` | **Exit 0** (`"upToDate":true`, 0 pending migrations) |

---

## 4. Production Database Compatibility

- **100% Compatible:** All four P0 database migrations (`20261128172229`–`20261128172916`) are already applied on `putvhowtkzsiunazkseh`, and `npx supabase db push --dry-run --remote` confirms the remote database is up to date.
- Application code queries `profiles.account_status`, `workspaces.status`, `workspaces.owner_user_id`, and `workspace_members.status`, all present in production.

---

## 5. Deployment Prerequisites & Rollback Considerations

### Prerequisites
1. Stage ONLY the 8 files in `erp-release-p0-020` (4 app/test files + 4 reconciled migration files; verify `008` and `.env*` are absent).
2. Commit and push to `origin/main` from `erp-release-p0-020`.
3. Verify Vercel Production build succeeds and promotes cleanly.

### Rollback Considerations
- **Application:** `git revert` on the Release 1 commit cleanly restores `src/lib/actions/business-actions.ts` and `src/app/api/search/route.ts` while leaving the hardened database RLS layer active.
- **Database:** All four applied migrations remain safely backward-compatible with active users and active workspaces.

