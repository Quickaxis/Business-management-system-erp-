# Project Architecture — Private Multi-Business Management OS

## 1. Architectural Vision

**Business OS** is a private command centre for a business owner operating multiple companies alongside an isolated personal finance & operations workspace.

Every module is built around one core rule: **every record belongs to an explicit workspace**.
- **Company Workspaces** isolate their own people, transactions, payment obligations, leads, projects, tasks, notes, and documents.
- **Personal Workspace** isolates personal finances, contacts, tasks, and documents—never mixed into company totals.
- **All Companies** is a consolidated reporting view across authorized company workspaces only (excluding Personal), and never permits saving new records without selecting an actual destination workspace.

---

## 2. Technology Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Framework | Next.js 16 (App Router + Cache Components + `proxy.ts`) | SSR, request-time `connection()`, Server Actions, Route Handlers |
| Language | TypeScript + Zod | Strict domain contracts & server-side input validation |
| Styling & UI | Tailwind CSS v4 + Radix UI + Lucide | Light-first neutral design system, accessible components |
| Database & Auth | Supabase (PostgreSQL + Invite-Only Auth + RLS) | Persistent relational ledger, profiles, workspaces, audit logs |
| Private File Storage | Cloudflare R2 (Server-Side SigV4 Presigned URLs) | Private bucket storage for bills, proofs, receipts & documents |
| PWA | Web App Manifest + Conservative Service Worker | Installable shell without caching authenticated HTML or API data |

---

## 3. Database Schema & Migrations (`supabase/migrations/`)

1. **`20261126000001_core_tables.sql` – `20261126000003_rls_and_grants.sql`** *(Applied on hosted Supabase)*:
   - `profiles`, `workspaces`, `workspace_members`, `workspace_settings`, `audit_logs`
   - Non-recursive `private.is_workspace_member()` and `private.is_workspace_owner()` helpers
2. **`20261127000004_people_and_money.sql`** *(Created locally, pending owner approval to push)*:
   - `people`, `person_upi_accounts`, `projects`, `project_person_links`, `payment_obligations`, `transactions` (`NUMERIC(14,2)`)
3. **`20261127000005_leads_tasks_notes_documents.sql`** *(Created locally, pending owner approval to push)*:
   - `leads`, `lead_activities`, `tasks`, `notes`, `document_metadata`
4. **`20261127000006_business_rls_and_triggers.sql`** *(Created locally, pending owner approval to push)*:
   - Cross-workspace FK & `workspace_id` immutability triggers across all 11 tables, `payment_obligations` settlement recalculation (`FOR UPDATE`), immutable `audit_logs` triggers, append-only `lead_activities`, strict RLS policies, and read-only `SECURITY INVOKER` SQL aggregation RPCs (`NUMERIC(16,2)` precision, zero row-cap truncation).

### Financial Status & Aggregation Rules
- **Actual Cash Flow & Obligation Settlement**: Only `recorded`, `proof_attached`, and `reconciled` transactions count toward Actual Money In, Actual Money Out, Net Cash Flow, Person/Project actuals, Reports, and Obligation `settled_amount`.
- **Pending Payments (`pending`, `initiated`)**: Tracked and displayed separately as unsettled pending payments; excluded from actual cash flow and obligation settlement until completed.
- **Cancelled (`cancelled`)**: Excluded from all cash-flow totals, pending totals, and obligation settlements while preserving audit history.
- **Database-Side Aggregation**: `getDashboardSummary`, `getMoneyData`, `getPeopleList`, `getProjectsList`, and `getReportsData` execute RLS-enforced `SECURITY INVOKER` PostgreSQL RPCs (`get_dashboard_financial_summary`, `get_monthly_cashflow_series`, `get_people_financial_totals`, `get_projects_financial_totals`, `get_reports_workspace_summary`, `get_reports_category_summary`) rather than truncating client-side query slices.

---

## 4. Application Routes

- **Public Auth (`(auth)`)**: `/login`, `/forgot-password`, `/reset-password`, `/auth/error`, `/auth/callback`, `/auth/confirm` (no public `/signup`).
- **Protected Workspace (`(app)`)**:
  - `/` — Overview Dashboard (period filters, 5 financial KPIs, Cash Flow chart, Recent Transactions, Receivables & Payables, Follow-ups, Tasks, Recent People, Business Activity)
  - `/companies` — Company workspace creation, editing & switching
  - `/people` & `/people/[id]` — People directory, duplicate mobile prevention, UPI IDs, contact shortcuts, full payment history
  - `/money` & `/money/[id]` — Money In / Money Out ledger, inline person creation, Receivables & Payables installments, audit history
  - `/leads` & `/leads/[id]` — Leads & Follow-ups (Pipeline Kanban & List views, activity timeline, Lead-to-Person conversion; `/crm` redirects to `/leads`)
  - `/projects` — Projects linked to real transaction inflows/outflows & tasks
  - `/tasks` — Workspace task board (`Today`, `Overdue`, `Upcoming`, `Completed`, `All`)
  - `/documents` — Private Cloudflare R2 document vault & saved notes
  - `/reports` — Company-wise cash flow & category breakdowns
  - `/personal` — Isolated Personal workspace overview
  - `/settings` — Owner profile, workspaces & storage status
- **Presigned Document Endpoints (`/api/documents/*`)**:
  - `POST /api/documents/upload-url` & `POST /api/documents/download-url` (verified via `supabase.auth.getUser()` and workspace RLS; fail closed with `503` if R2 credentials are unset).
