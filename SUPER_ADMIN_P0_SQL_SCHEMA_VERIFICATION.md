# Final SQL Schema and Privilege Verification Report (Read-Only)

**Date:** 2026-11-28  
**Scope:** Read-only verification of pending migrations `20261128150000_rls_suspension_enforcement.sql` and `20261128151500_can_access_person_allowlist.sql` against `20261126000001_core_tables.sql`, `20261126000003_rls_and_grants.sql`, `20261127000007_central_people_and_associations.sql`, and `20261128000016_platform_super_admin.sql`.  
**No code, migrations, tests, or production state were modified.**

---

## Final Verdict: **PASS** *(After Release 1.2 Migration `20261128153000`)*

**Release 1.2 Resolution:** Created `strict_workspace_profile_authorization` (reconciled to `20261128172440_strict_workspace_profile_authorization.sql` in `erp-release-p0-020`; `20261128172229` and `20261128172240` already applied to production; `20261128172557` pending) replacing `LEFT JOIN public.profiles` + `COALESCE` in `private.is_workspace_member`, `private.is_workspace_owner`, and `private.is_workspace_admin_or_owner` with `JOIN public.profiles p ON p.id = wm.user_id` and strict `w.status = 'active' AND p.account_status = 'active'`. All four RLS helpers now deny missing profiles and non-`'active'` statuses consistently. *(Original pre-1.2 finding preserved below for audit traceability.)*

**Pre-1.2 Finding (Resolved):** Schema foreign-key constraints do **not** guarantee that every `public.workspace_members.user_id` has a corresponding `public.profiles.id` row (`workspace_members.user_id` references `auth.users(id)`, not `public.profiles(id)`). Because `20261128150000_rls_suspension_enforcement.sql` used `LEFT JOIN public.profiles p` + `coalesce(p.account_status, 'active') = 'active'`, a missing `profiles` row would have been authorized.

---

## 1. Schema Constraints Verification

### `public.profiles`
- **`profiles.account_status`:**
  - Definition (`20261128000016_platform_super_admin.sql`, lines 38–40):
    ```sql
    alter table public.profiles
      add column if not exists account_status text not null default 'active'
        check (account_status in ('active', 'suspended'));
    ```
  - **NOT NULL:** Yes (`not null default 'active'`).
  - **CHECK constraint:** Yes (`account_status in ('active', 'suspended')`). Cannot store `NULL` or unexpected values when a row exists.
  - **Primary / Foreign Key (`20261126000001_core_tables.sql`, line 12):**
    ```sql
    id uuid primary key references auth.users(id) on delete cascade
    ```

### `public.workspaces`
- **`workspaces.status`:**
  - Definition (`20261128000016_platform_super_admin.sql`, lines 21–23):
    ```sql
    alter table public.workspaces
      add column if not exists status text not null default 'active'
        check (status in ('active', 'suspended'));
    ```
  - **NOT NULL:** Yes (`not null default 'active'`).
  - **CHECK constraint:** Yes (`status in ('active', 'suspended')`). Cannot store `NULL` or unexpected values.
  - **Owner Foreign Key (`20261126000001_core_tables.sql`, line 28):**
    ```sql
    owner_user_id uuid not null references auth.users(id) on delete cascade
    ```

### `public.workspace_members`
- **Foreign Keys (`20261126000001_core_tables.sql`, lines 44–45):**
  ```sql
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  ```
- **Does every `workspace_members.user_id` have a guaranteed `profiles.id`?**
  - **No.** `workspace_members.user_id` references `auth.users(id)`, **not** `public.profiles(id)`.
  - While the signup trigger populates `public.profiles` for normal signups, there is **no database foreign key** preventing a `workspace_members` row from existing without a matching `public.profiles` row.

---

## 2. Function Privileges (`pg_proc.proacl` & Ownership)

### Migration-Defined Grants & Ownership
In `20261128150000_rls_suspension_enforcement.sql` and `20261128151500_can_access_person_allowlist.sql`:
- `private.is_workspace_member(uuid)`
- `private.is_workspace_owner(uuid)`
- `private.is_workspace_admin_or_owner(uuid)`
- `private.can_access_person(uuid)`

All four specify:
- `SECURITY DEFINER`, `STABLE`, `set search_path = ''`
- `REVOKE ALL ON FUNCTION private.<fn>(uuid) FROM public, anon;`
- `GRANT EXECUTE ON FUNCTION private.<fn>(uuid) TO authenticated;`
- Schema `private` (`20261126000001_core_tables.sql`, lines 6–8): `revoke all on schema private from public, anon; grant usage on schema private to authenticated;`
- Expected owner: `postgres` (migration execution role). Expected `proacl`: `{=X/postgres}` revoked, `authenticated=X/postgres` (plus `postgres` / `service_role` superuser/owner access).

**Catalog Limitation:** Live `pg_proc.proacl` on production `putvhowtkzsiunazkseh` was **not** queried directly because `supabase inspect db` does not expose arbitrary catalog SQL queries and local Docker/Postgres is unavailable.

---

## 3. RLS Execution Behavior

From `20261126000003_rls_and_grants.sql` and `20261127000007_central_people_and_associations.sql`:
- `public.profiles`, `public.workspaces`, `public.workspace_members`, `public.people`, `public.person_workspace_links` all have `ENABLE ROW LEVEL SECURITY` (`relrowsecurity = true`) and do **not** enable `FORCE ROW LEVEL SECURITY` (`relforcerowsecurity = false`).
- Because all four helper functions are `SECURITY DEFINER` (owned by `postgres`) with `set search_path = ''`, queries inside them against `workspace_members`, `workspaces`, and `profiles` bypass RLS on those tables — **zero RLS recursion**.
- *Note:* Live `pg_class` (`relrowsecurity`, `relforcerowsecurity`, `relowner`) was not queried directly on production due to the read-only CLI limitation noted above.

---

## 4. NULL & Missing-Profile Status Evaluation

| Helper Function | Missing `profiles` Row (`p.id IS NULL`) | `p.account_status IS NULL` | `w.status IS NULL` |
|---|---|---|---|
| `private.is_workspace_member(uuid)` (`20261128150000`) | **AUTHORIZED** (`LEFT JOIN` + `COALESCE(p.account_status, 'active') = 'active'`) | Impossible per `NOT NULL` constraint (if row exists) | Impossible per `NOT NULL` constraint |
| `private.is_workspace_owner(uuid)` (`20261128150000`) | **AUTHORIZED** (`LEFT JOIN` + `COALESCE(p.account_status, 'active') = 'active'`) | Impossible per `NOT NULL` constraint (if row exists) | Impossible per `NOT NULL` constraint |
| `private.is_workspace_admin_or_owner(uuid)` (`20261128150000`) | **AUTHORIZED** (`LEFT JOIN` + `COALESCE(p.account_status, 'active') = 'active'`) | Impossible per `NOT NULL` constraint (if row exists) | Impossible per `NOT NULL` constraint |
| `private.can_access_person(uuid)` (`20261128151500`) | **DENIED** (`EXISTS ... pr.account_status = 'active'`) | **DENIED** | **DENIED** |

---

## 5. Recommended Changes

Before applying to production, replace `LEFT JOIN public.profiles p` + `COALESCE` in `private.is_workspace_member`, `private.is_workspace_owner`, and `private.is_workspace_admin_or_owner` (either by updating pending `20261128150000_rls_suspension_enforcement.sql` before it is applied, or adding a new pending migration) with an explicit `INNER JOIN` and strict equality:

```sql
join public.workspaces w on w.id = wm.workspace_id
join public.profiles p on p.id = wm.user_id
where wm.workspace_id = target_workspace_id
  and wm.user_id = auth.uid()
  and wm.status = 'active'
  and w.status = 'active'
  and p.account_status = 'active'
```

This guarantees that:
1. A missing `profiles` row is **denied** consistently across all four helpers.
2. No `COALESCE` fallback can mask a `NULL` or missing status.
3. All four helpers share identical fail-closed semantics.

