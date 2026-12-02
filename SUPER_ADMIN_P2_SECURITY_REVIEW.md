# Release 3 — Independent P2 Security & Data-Accuracy Review

**Date:** 2026-11-28  
**Scope:** Read-only adversarial review of Release 3 in `erp-release-p2-022` (`26f7f4b` baseline): `supabase/migrations/20261128180050_platform_super_admin_p2_controls.sql`, `src/app/api/super-admin/directory/route.ts`, `src/app/super-admin/error.tsx`, `src/lib/super-admin/super-admin-utils.ts`, `src/lib/data/super-admin-queries.ts`, `src/components/super-admin/super-admin-dashboard.tsx`, and `src/lib/super-admin/super-admin-utils.test.ts`.  
**Mode:** Review only — no code, migrations, tests, or production state were modified.

---

## Executive Verdict: **PASS WITH CONCERNS**

**Production Readiness Verdict:** **READY FOR PRODUCTION MIGRATION & DEPLOY** (concerns are Low/Informational data-accuracy & test-coverage caveats, with zero Critical/High/Medium security vulnerabilities).

---

## Findings Summary

### Critical / High / Medium Findings
- **None.**

### Low / Informational Findings
1. **Storage Usage Reflects Active `document_metadata` Bytes Only (Not Physical Bucket / Orphaned Bytes):**
   - `platform_list_workspaces_page` aggregates `sum(dm.file_size_bytes)` from `public.document_metadata` where `dm.deleted_at is null`.
   - Soft-deleted documents in Recycle Bin (`deleted_at IS NOT NULL`) and orphaned/pending-cleanup objects in `storage.objects` (`business-erp-vault`) or R2 are excluded. The UI accurately labels this **"Active Storage (X active docs)"**, so it is not misleading, but operators should note it measures active recorded document metadata rather than raw bucket billing bytes.
2. **Missing Request-Cancellation Guard on Workspace Members Modal:**
   - In `super-admin-dashboard.tsx`, `fetchWorkspaceMembers(ws.id, page)` does not use an `AbortController` or latest-request ID check; rapidly switching between two workspaces before the first fetch resolves could briefly display the prior workspace's member page.
3. **Static SQL/Route Tests Only (No Live PostgreSQL Runtime Execution):**
   - `super-admin-utils.test.ts` tests real pure functions (`normalizePlatformPagination`, `sanitizePlatformSearchTerm`, `formatPlatformStorageBytes`), while SQL RPCs (`platform_list_*_page`, `platform_list_workspace_members`), `directory/route.ts`, and `error.tsx` are verified via static invariants because Docker/local Postgres is unavailable.

---

## 1. Database RPC Security & Migration Review (`20261128180050`)

- **All 4 New RPCs (`platform_list_workspaces_page`, `platform_list_users_page`, `platform_list_workspace_members`, `platform_list_audit_logs_page`):**
  - Enforce `if not private.is_platform_super_admin() then raise exception ...` before any query.
  - Use `SECURITY DEFINER`, `STABLE`, `set search_path = ''`, and zero dynamic SQL string execution.
  - Explicitly `REVOKE ALL ... FROM public, anon` and `GRANT EXECUTE ... TO authenticated`.
  - `private.escape_ilike_pattern(text)` has `REVOKE ALL ... FROM public, anon, authenticated` and escapes `\`, `%`, `_` with `escape '\'`.
  - **No PostgREST Overload Ambiguity:** Distinct `*_page` / `*_members` names leave existing `016` RPCs untouched.
  - **Migration `008` & P0/P1 Migrations:** `008` is absent; P0 and P1 migrations are unmodified.

---

## 2. Pagination, Search & Workspace Member Listing Review

- **Server-Side Pagination:** `SuperAdminDashboard` no longer downloads the full directory; initial load fetches Page 1 (25 items) and subsequent page/search/filter changes call `GET /api/super-admin/directory`.
- **Clamping & Determinism:** `p_page` is clamped `>= 1`, `p_page_size` is clamped `1..100`, `total_count` and `has_more` are computed server-side, and all queries use deterministic tie-breaker sorting (`created_at desc, id desc` or `role_rank asc, created_at asc, id asc`).
- **Workspace Member Listing:** Enforces `private.is_platform_super_admin()`, verifies `p_workspace_id` exists, filters strictly by `wm.workspace_id = p_workspace_id`, uses `LEFT JOIN public.profiles` + `LEFT JOIN auth.users` so members without a profile row still appear with safe defaults, and exposes zero passwords or tokens.

---

## 3. API Route & Error Boundary Review

- **`GET /api/super-admin/directory` (`src/app/api/super-admin/directory/route.ts`):**
  - Gates with `requirePlatformSuperAdminMutation("api")` (`401`/`403`/`503`) before any DB query.
  - Sets `Cache-Control: private, no-store, max-age=0` on all responses.
  - Validates `workspaceId` with `z.string().uuid()`, clamps `page`/`pageSize`, whitelists `status`/`type`/`filter`/`targetType`, and returns generic `500` errors on failure.
- **`src/app/super-admin/error.tsx`:**
  - Client boundary preserving `SuperAdminShell` navigation, with `Retry` (`reset()`) and `Return to Overview`, rendering zero `error.stack`, `error.message`, DB details, or secrets.

