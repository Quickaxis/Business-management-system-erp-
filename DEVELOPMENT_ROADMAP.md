# Development Roadmap — Private Multi-Business Management OS

## Completed Foundation & Overhaul

### Phase 1: Design System & Responsive Command Shell *(Complete)*
- Light-first neutral UI primitives, collapsible desktop sidebar, mobile bottom navigation (`Home`, `People`, central `Quick Add`, `Money`, `More`), and PWA foundation.

### Phase 2: Invite-Only Supabase Auth & Workspaces *(Complete)*
- Invite-only authentication (`enable_signup = false` on Supabase Auth, `/signup` removed, server-only `scripts/admin-create-user.mjs` & `scripts/admin-confirm-user.mjs`).
- Next.js 16 `proxy.ts` + `connection()` request-time boundary fixing `Date.now()` prerendering under Cache Components.
- Core schema (`profiles`, `workspaces`, `workspace_members`, `workspace_settings`, `audit_logs`) with non-recursive RLS applied on hosted Supabase.
- Functional `/companies` and `/settings` connected to authenticated owner profile and live workspaces.

### Phase 3: Full-Stack Operational Workflows & R2 Architecture *(Implemented Locally — Migrations 004–006 Pending Owner Approval to Push)*
- **SQL Migrations (`004`–`006`)**: `people`, `person_upi_accounts`, `projects`, `project_person_links`, `payment_obligations`, `transactions` (supporting `pending`, `initiated`, `recorded`, `proof_attached`, `reconciled`, and `cancelled` statuses), `leads`, `lead_activities`, `tasks`, `notes`, `document_metadata`, triggers, RLS policies, and `SECURITY INVOKER` SQL aggregation RPCs (removing 300-row limits).
- **Navigation & UX Overhaul**: Renamed `CRM` -> `Leads` (**Leads & Follow-ups**), removed dev-only toggles and sample data, unified active workspace across server/client via `business_os_workspace` preference cookie + server-side membership validation.
- **Functional Modules**:
  - Real Overview Dashboard with reporting period filters (`Today`, `This Week`, `This Month`, `Last Month`, `This Year`, `Custom`)
  - People Directory (`/people`, `/people/[id]`) with multi-role support, duplicate phone check, UPI IDs, and payment history
  - Money Ledger (`/money`, `/money/[id]`) with Money In, Money Out, inline person creation, Receivables/Payables partial installments, and transaction audit history
  - Leads & Follow-ups (`/leads`, `/leads/[id]`) with Kanban & List views, activity timeline, and Lead-to-Person conversion
  - Quick Capture (`Note`, `Money In`, `Money Out`, `Expense`, `Lead`, `Task`) with real Supabase persistence
  - Projects (`/projects`), Tasks (`/tasks`), Reports (`/reports`), Personal (`/personal`), and Cloudflare R2 presigned upload/download APIs (`/api/documents/*`)

---

## Remaining / Next Steps

1. **Push Migrations `004`–`006`** after owner review (`npx supabase db push --remote`).
2. **Configure Cloudflare R2 Credentials** (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT`) in server env / Vercel to activate document uploads and QR evidence storage.
3. **Future Enhancements**: CSV/PDF report exports, multi-user employee invitations (`workspace_members` `admin`/`member`/`viewer`), and optional TOTP 2FA enforcement.
