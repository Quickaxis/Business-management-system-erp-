# BUSINESS ERP — Remaining Roadmap & Task Tracker

**Last Updated:** 2026-11-28  
**Latest Production Release:** `0b26f0a` (Cron Reliability, Suspension Guards & Overlap Protection)

---

## Roadmap Overview

### 1. Super Admin Completion *(Release 1 P0 Implemented Locally — Pending Migration Apply & Deploy)*
- [x] Full-stack audit of Super Admin DB, RLS, RPCs, auth, API, UI, and tests ([SUPER_ADMIN_AUDIT.md](./SUPER_ADMIN_AUDIT.md))
- [x] **Release 1 (P0):** Enforce `profiles.account_status = 'active'` in `requireAuthedUserAndWorkspace()` & `requireAuthedActiveUser()` (`src/lib/actions/business-actions.ts`, `src/lib/auth/suspension-guard.ts`)
- [x] **Release 1 (P0):** Enforce active user & active workspace filtering in `src/app/api/search/route.ts`
- [x] **Release 1 (P0):** Enforce `workspaces.status = 'active'` and `profiles.account_status = 'active'` in core RLS helpers (`supabase/migrations/20261128150000_rls_suspension_enforcement.sql`) — *ready for review; not yet applied to production*
- [x] **Release 1 Verification:** 140/140 unit tests, `tsc --noEmit`, `eslint --max-warnings=0`, and `npm run build` passed ([SUPER_ADMIN_P0_REMEDIATION.md](./SUPER_ADMIN_P0_REMEDIATION.md))
- [x] **Release 1 Independent Security Review:** `PASS WITH CONCERNS` — 1 High (`can_access_person` blocklist vs. allowlist) & 2 Medium findings documented ([SUPER_ADMIN_P0_SECURITY_REVIEW.md](./SUPER_ADMIN_P0_SECURITY_REVIEW.md))
- [x] **Release 1.1 Follow-Up Fixes:** Created `20261128151500_can_access_person_allowlist.sql` (explicit `'active'` allowlist) and hardened `isPermittedActiveStatus()` in `suspension-guard.ts` (144/144 tests, `tsc`, `eslint`, `build` passed)
- [x] **Release 1 Production Database Migrations:** All 4 Release 1 P0 migrations applied and reconciled in `erp-release-p0-020` (`20261128172229`, `20261128172240`, `20261128172859`, `20261128172916`; remote dry-run `"upToDate":true`) ([SUPER_ADMIN_P0_RELEASE_READINESS.md](./SUPER_ADMIN_P0_RELEASE_READINESS.md))
- [x] **Release 1 App Code Deployed:** Pushed `d53738a` to `origin/main`
- [x] **Release 2 (P1) Implemented in `erp-release-p1-021`:** Guarded `getPlatformSystemHealthSnapshot()` before `verifyActiveStorageHealth()`, and created `20261128174023_exclude_suspended_workspaces_from_health_backlog.sql` to exclude suspended workspaces from `recurring_due_backlog` ([SUPER_ADMIN_P1_REMEDIATION.md](./SUPER_ADMIN_P1_REMEDIATION.md))
- [x] **Release 2 (P1) Independent Security Review:** **PASS** — Ready for production migration & deploy ([SUPER_ADMIN_P1_SECURITY_REVIEW.md](./SUPER_ADMIN_P1_SECURITY_REVIEW.md))
- [x] **Release 2 (P1) Production Apply & Deploy:** Applied `20261128175333_exclude_suspended_workspaces_from_health_backlog.sql` and pushed `26f7f4b` to `origin/main`
- [x] **Release 3 (P2) Implemented in `erp-release-p2-022`:** Server-side pagination/search (`workspaces`, `users`, `audit`, `members`), per-workspace storage usage, workspace member listing, and `src/app/super-admin/error.tsx` ([SUPER_ADMIN_P2_REMEDIATION.md](./SUPER_ADMIN_P2_REMEDIATION.md))
- [x] **Release 3 (P2) Independent Security Review:** **PASS WITH CONCERNS** — Ready for production migration & deploy ([SUPER_ADMIN_P2_SECURITY_REVIEW.md](./SUPER_ADMIN_P2_SECURITY_REVIEW.md))
- [ ] **Release 3 (P2) Production Apply & Deploy:** Apply `20261128180050_platform_super_admin_p2_controls.sql` and push `erp-release-p2-022` to `origin/main`
- [ ] **P3:** Render sanitized `metadata` in Audit Trail & clear action banners on tab change

**Next Recommended Task:** Apply `20261128180050_platform_super_admin_p2_controls.sql` and deploy Release 3 (`erp-release-p2-022`), then proceed to Budgets removal.

### 2. Budgets Removal *(Pending)*
- [ ] Audit all Budgets UI pages, components, navigation links, server actions, queries, tests, and cron/notification references
- [ ] Remove Budgets routes, UI components, actions, and sidebar/command-search entries cleanly
- [ ] Ensure recurring/notification/health RPCs gracefully handle or stop querying removed Budgets features without breaking existing DB data

### 3. Approvals Removal *(Pending)*
- [ ] Audit all Approvals UI pages, components, navigation links, server actions, queries, tests, and `platform_get_system_health()` (`pending_approvals_backlog`)
- [ ] Remove Approvals routes, UI components, actions, and sidebar/command-search entries cleanly
- [ ] Verify Money In / Money Out transactions and notifications remain unaffected

### 4. Sidebar Cleanup *(Pending)*
- [ ] Audit `src/lib/navigation.ts`, `desktop-sidebar.tsx`, `mobile-bottom-nav.tsx`, `top-bar.tsx`, and `command-search-dialog.tsx`
- [ ] Remove removed-module links (Budgets, Approvals) and streamline primary/secondary navigation

### 5. Leads and Projects Review *(Pending)*
- [ ] Audit Leads (`/leads`, `/leads/[id]`) and Projects (`/projects`) pages, actions, RLS, associations, and mobile responsiveness
- [ ] Fix any bugs, broken links, or workspace-isolation gaps

### 6. Core ERP Regression Testing *(Pending)*
- [ ] Run full unit test suite (`node --experimental-strip-types --test`), `tsc --noEmit`, `eslint --max-warnings=0 .`, and `npm run build`
- [ ] Verify core flows: Auth, Workspaces (Company + Personal + All Companies), People, Money In/Out, UPI, Recurring, Notifications, Documents/Storage, Recycle Bin, Reports, Settings, and Super Admin

### 7. Security and Performance Review *(Pending)*
- [ ] Re-verify RLS policies across all active tables (including suspension enforcement)
- [ ] Verify zero service-role leaks, fail-closed API/cron routes, `Cache-Control: no-store` on sensitive endpoints, and no N+1 query bottlenecks

### 8. Final Production Verification *(Pending)*
- [ ] Verify pending Vercel production deployment (`0b26f0a` and subsequent releases) in Vercel Dashboard (Cron Jobs + Runtime Logs)
- [ ] Apply any required forward migrations via clean isolated release worktree (excluding migration `008`)
- [ ] Smoke-test production `/login`, `/super-admin`, `/api/super-admin/health`, and core ERP modules

