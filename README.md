# Business OS

<p align="center">
  <strong>A workspace-first operating system for managing multiple businesses in one place.</strong>
  <br />
  Keep company operations, financial records, people, projects, and personal activity organised without mixing workspaces.
</p>

<p align="center">
  <a href="https://bgms-pearl.vercel.app">Open Business OS</a>
  ·
  <a href="PROJECT_ARCHITECTURE.md">Architecture</a>
  ·
  <a href="DEVELOPMENT_ROADMAP.md">Roadmap</a>
  ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000?logo=next.js&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" />
  <img alt="Supabase" src="https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E?logo=supabase&logoColor=white" />
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?logo=tailwindcss&logoColor=white" />
  <img alt="Access" src="https://img.shields.io/badge/Access-Invite--only-64748B" />
</p>

---

## Overview

Business OS is a multi-workspace business management platform designed to bring day-to-day operations into one organised system. It combines financial tracking, customer and lead management, project coordination, reporting, and document storage.

The application is **invite-only**. Each record belongs to an explicit workspace, so company information stays separated from personal records. Consolidated company reporting includes only the company workspaces the signed-in user is authorised to access.

## What it includes

| Area | Capabilities |
| --- | --- |
| **Workspaces** | Multiple company workspaces, workspace switching, and a separate Personal workspace |
| **Dashboard** | Financial KPIs, cash-flow trends, recent activity, receivables, payables, and follow-ups |
| **People** | Contact directory, roles, UPI details, and payment history |
| **Money** | Money-in and money-out ledger, transaction history, and partial settlement tracking |
| **Leads** | Pipeline and list views, follow-up activity, and lead-to-person conversion |
| **Projects** | Projects connected to people, transactions, and tasks |
| **Tasks & Notes** | Workspace-level task management and saved notes |
| **Documents** | Private document vault with authenticated upload and download flows |
| **Reports** | Workspace-aware cash-flow and category reporting |
| **Administration** | Platform administration, workspace oversight, and audit history |

## Product principles

- **Workspace isolation:** company data and personal records are kept in separate workspaces.
- **Authoritative permissions:** Supabase Row Level Security (RLS) is used to enforce database access boundaries.
- **Traceable operations:** important changes are recorded through audit history.
- **Server-side validation:** sensitive operations are validated on the server rather than trusted to the browser.
- **Private files:** document access uses authenticated, workspace-authorised upload and download flows.

## Technology

| Layer | Stack |
| --- | --- |
| Application | Next.js 16 App Router, React 19, TypeScript |
| Validation | Zod |
| UI | Tailwind CSS v4, Radix UI, Lucide |
| Database & authentication | Supabase, PostgreSQL, Row Level Security |
| File storage | Supabase Storage by default; Cloudflare R2 is optional |
| Hosting | Vercel |

## Run locally

### 1. Requirements

- Node.js compatible with Next.js 16
- npm
- A Supabase project with the required database schema

### 2. Install dependencies

```bash
git clone https://github.com/Quickaxis/Business-management-system-erp-.git
cd Business-management-system-erp-
npm install
```

### 3. Configure environment

Copy the example environment file:

```bash
# macOS / Linux
cp .env.example .env.local

# Windows PowerShell
Copy-Item .env.example .env.local
```

Set the required values in `.env.local`:

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon client key |
| `NEXT_PUBLIC_SITE_URL` | Application origin used for authentication redirects |

Optional integrations are documented in [`.env.example`](.env.example), including storage provider settings, Cloudflare R2, scheduled jobs, and the Gemini-powered payment screenshot scanner.

> **Security:** never place service-role keys, storage secrets, cron secrets, or AI provider keys in a `NEXT_PUBLIC_*` variable. Never commit `.env.local` or real credentials.

### 4. Start the development server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Database migrations

Database schema changes are versioned in [`supabase/migrations/`](supabase/migrations/). Review each migration and confirm the target Supabase environment before applying it. Do not apply pending migrations blindly to a production project.

## Quality checks

Run these before submitting a change:

```bash
npx tsc --noEmit
npx eslint --max-warnings=0 .
npm run build
```

The Super Admin unit tests can be run with:

```bash
node --experimental-strip-types --test src/lib/super-admin/user-deletion.test.ts src/lib/super-admin/super-admin-utils.test.ts
```

## Project documentation

- [Project architecture](PROJECT_ARCHITECTURE.md)
- [Design system](DESIGN_SYSTEM.md)
- [Development roadmap](DEVELOPMENT_ROADMAP.md)
- [Security notes](SECURITY.md)
- [Super Admin audit](SUPER_ADMIN_AUDIT.md)

## Access

Business OS uses invite-only authentication. No public self-service sign-up or demo credentials are published in this repository.

---

<p align="center">
  Built for clearer operations across businesses.
</p>
