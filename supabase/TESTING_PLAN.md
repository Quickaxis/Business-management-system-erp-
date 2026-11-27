# Phase 2 Testing & Security Verification Plan

Because live Supabase environment variables (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`) and a running local/remote Supabase database are not connected in this workspace yet, execute the steps below once your Supabase project is linked and migrations are applied.

---

## 1. Apply Migrations & Run SQL RLS Sanity Script

1. Apply migrations in order:
   - `supabase/migrations/20261126000001_core_tables.sql`
   - `supabase/migrations/20261126000002_functions_and_triggers.sql`
   - `supabase/migrations/20261126000003_rls_and_grants.sql`
2. Run `supabase/tests/rls_verification.sql` in the Supabase SQL Editor (it runs inside `BEGIN ... ROLLBACK` so it leaves no test artifacts).
   - Expected: RLS enabled on all 5 tables; duplicate `personal` workspace insert fails with `unique_violation`; `anon` role receives `insufficient_privilege`.

---

## 2. Authentication, Invite-Only & Session Flow Tests

1. **Protected route enforcement**:
   - In an incognito window (no cookies), visit `/`, `/companies`, `/settings`, `/money`.
   - Expected: Redirects to `/login?next=...`.
2. **Public signup disabled (UI + Provider)**:
   - Visit `/login` -> verify no "Create an account" link appears.
   - Visit `/signup` -> verify no registration form is served (redirects to `/login` or returns 404).
   - `GET /auth/v1/settings` -> `"disable_signup": true`.
   - `POST /auth/v1/signup` -> rejected (`HTTP 422`).
3. **Admin-provisioned user (User A)**:
   - Provision User A via Supabase Dashboard (**Authentication -> Users**) or `scripts/admin-create-user.mjs`.
   - Sign in at `/login` -> lands on `/`.
   - Verify in Supabase Table Editor:
     - 1 row in `public.profiles` for User A
     - 1 row in `public.workspaces` (`type = 'personal'`, `name = 'Personal'`)
     - 1 row in `public.workspace_members` (`role = 'owner'`, `status = 'active'`)
     - 1 row in `public.workspace_settings`
     - 1 row in `public.audit_logs` (`action = 'workspace.created'`)
4. **Session persistence & Logout**:
   - Refresh `/` -> user remains signed in with full name and email displayed.
   - Open Owner menu (or `/settings`) -> click **Sign out** -> redirected to `/login`; visiting `/` redirects back to `/login`.
5. **Login & Password Reset**:
   - Visit `/forgot-password`, submit User A's email, open reset link (`/auth/callback?next=/reset-password`), set new password, verify redirect to `/` and login with new password.

---

## 3. Workspace Management Tests

1. **Company creation & Zod validation**:
   - On `/companies`, submit empty or 1-char name -> rejected cleanly.
   - Create `"Brahmaputra Estates"` (`Real Estate`) -> appears in Companies list with owner name & creation date; `workspace_members` (`owner`), `workspace_settings`, and `audit_logs` (`workspace.created`) created automatically.
2. **Company editing**:
   - Click **Edit** on `"Brahmaputra Estates"`, update name/type -> saves and records `workspace.updated` in `audit_logs`.
3. **Workspace switching**:
   - Switch between `All Companies`, `Brahmaputra Estates`, and `Personal` in the top-bar Workspace Switcher.
   - Confirm Personal remains separate and non-deletable.
4. **Profile editing**:
   - On `/settings`, update Full Name and click **Save Profile** -> refresh page and confirm updated name persists in Top Bar and Overview greeting.

---

## 4. Two-User Isolation & Authorization Verification (Critical)

Create a second test account (**User B**) in an incognito browser session, then verify:

1. **Profile isolation**: User A querying `profiles` via Supabase browser client (`supabase.from('profiles').select('*')`) receives ONLY User A's row; attempting `.eq('id', userB_id)` returns 0 rows; `.update(...).eq('id', userB_id)` updates 0 rows.
2. **Workspace isolation**: User A querying `workspaces` receives ONLY User A's personal and company workspaces — never User B's workspaces.
3. **Cross-tenant update prevention**: User A attempting `.from('workspaces').update({ name: 'Hacked' }).eq('id', userB_workspace_id)` updates 0 rows / fails RLS check.
4. **Membership escalation prevention**: User A attempting `.from('workspace_members').insert({ workspace_id: userB_workspace_id, user_id: userA_id, role: 'owner' })` fails with permission denied (`42501`) because `INSERT` is revoked from `authenticated`.
5. **Ownership tamper prevention**: User A attempting `.from('workspaces').update({ owner_user_id: userB_id }).eq('id', userA_company_id)` is blocked by both RLS `WITH CHECK` and `private.handle_workspace_updated()`.
6. **Audit log immutability**: User A attempting `UPDATE` or `DELETE` on `audit_logs` fails with permission denied.
7. **Anonymous access**: Unauthenticated REST call to `/rest/v1/workspaces` or `/rest/v1/profiles` with only the publishable key returns empty / `401`/`403` permission denied.

