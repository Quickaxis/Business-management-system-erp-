# Security Architecture & Guidelines — Private Multi-Business Management OS

Security is a foundational requirement of this system. All contributors must preserve the controls below.

---

## 1. Core Security Principles

1. **Zero Secret Exposure in Client Code**
   - Only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are exposed to browser/SSR public configuration (`src/lib/supabase/config.ts`).
   - Never expose `SUPABASE_SERVICE_ROLE_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, or private tokens in client components or `NEXT_PUBLIC_*` variables.
   - Missing environment variables fail closed: protected routes redirect to `/login`, and mutations refuse to execute without credentials.

2. **Strict Privacy for Personal & Business Records**
   - Personal workspaces (`type = 'personal'`) are automatically provisioned once per user (enforced by partial unique index `workspaces_one_personal_per_owner_idx`).
   - Personal records are never mixed into company views.
   - Future Super Admin / platform support roles must never receive automatic access to private payment evidence, documents, or financial records.

---

## 2. Authentication & Session Validation (Phase 2 — Private / Invite-Only)

- **Invite-Only Access Control**:
  - Public registration is disabled at the Supabase Auth provider level (`supabase/config.toml` -> `[auth] enable_signup = false`), rejecting direct `/auth/v1/signup` API requests (`HTTP 422`).
  - No `/signup` route or public registration action exists in the Next.js application.
  - New users can only be provisioned by the administrator via **Supabase Dashboard -> Authentication -> Users** or the server-only CLI script (`scripts/admin-create-user.mjs`), which runs strictly outside the web app using `SUPABASE_SERVICE_ROLE_KEY` from the server shell environment (never exposed to browser code, `NEXT_PUBLIC_*`, Git, or logs).
  - No service-role-powered account creation HTTP endpoint exists in the web application.
- **Supabase Auth + SSR Cookies**: Configured via `@supabase/ssr` with dedicated browser (`client.ts`), Server Component (`server.ts`), and Server Action / Route Handler (`action.ts`) clients.
- **Next.js 16 `src/proxy.ts`**: Refreshes session cookies on every request and redirects unauthenticated requests away from protected routes using `supabase.auth.getUser()`.
- **Authoritative Server Validation**: Every protected page under `src/app/(app)/` runs `requireAuthenticatedAppContext()` (`supabase.auth.getUser()`), and every Server Action re-verifies `supabase.auth.getUser()` before touching the database. Never rely on `getSession()` alone server-side.
- **RLS-Enforced Financial Aggregation RPCs**: Financial summary and reporting RPCs (`get_dashboard_financial_summary`, `get_monthly_cashflow_series`, `get_people_financial_totals`, `get_projects_financial_totals`, `get_reports_workspace_summary`, `get_reports_category_summary`) run strictly as `SECURITY INVOKER` with `SET search_path = ''`, preserving caller RLS workspace isolation with zero service-role usage and aggregating completed (`recorded`, `proof_attached`, `reconciled`) vs pending (`pending`, `initiated`) vs `cancelled` transactions consistently in PostgreSQL `NUMERIC`.
- **Open Redirect & Host Poisoning Protection**: All `next` query parameters on `/login`, `/auth/callback`, and `/auth/confirm` pass through `sanitizeRedirectPath()`. Authentication email redirects (`forgotPasswordAction`) derive the origin exclusively from `NEXT_PUBLIC_SITE_URL` (requiring an absolute HTTPS URL in production and permitting only HTTPS or explicit localhost HTTP in development, failing closed if missing or invalid—never trusting `Host` or `X-Forwarded-Host` headers).

---

## 3. PostgreSQL Row Level Security & Grants (Phase 2)

Migrations in `supabase/migrations/20261126000001..000003` enforce:

- **Default-Deny Grants**: All privileges on `profiles`, `workspaces`, `workspace_members`, `workspace_settings`, and `audit_logs` are revoked from `PUBLIC` and `anon`, and only minimal required privileges are granted to `authenticated`.
- **Non-Recursive Membership Helpers**: `private.is_workspace_member(uuid)` and `private.is_workspace_owner(uuid)` live in the non-exposed `private` schema with `SECURITY DEFINER`, `SET search_path = ''`, and execute permissions restricted to `authenticated`.
- **No Unauthenticated Fallback Clauses**: No policy uses `auth.uid() IS NULL OR ...`.
- **Table Policies**:
  - `profiles`: `SELECT` and `UPDATE` restricted to `auth.uid() = id`.
  - `workspaces`: `SELECT` restricted to owner/members; `INSERT` restricted to `type = 'company' AND owner_user_id = auth.uid()`; `UPDATE` restricted to active workspace owner, with `BEFORE UPDATE` trigger `private.handle_workspace_updated()` blocking changes to `owner_user_id` or `type`.
  - `workspace_members`: `SELECT` only for workspace members; client `INSERT`/`UPDATE`/`DELETE` revoked so users cannot self-promote or join other users' workspaces.
  - `workspace_settings`: `SELECT` for members; `UPDATE` for owners.
  - `audit_logs`: `SELECT` for members; `INSERT`/`UPDATE`/`DELETE` revoked from clients so audit history is immutable and written only by `SECURITY DEFINER` triggers.

---

## 4. External File Storage (Cloudflare R2 — Planned Phase 3)

- Private bucket only; presigned short-lived PUT/GET URLs generated exclusively on the server after verifying session & workspace ownership.
- No binary files stored inside PostgreSQL rows.

---

## 5. PWA & Caching Security

- `public/sw.js` caches only `/icons/*` static assets and explicitly bypasses HTML document navigations, `/api/*`, and `/_next/data/*` so authenticated pages and private data are never cached by the service worker.
