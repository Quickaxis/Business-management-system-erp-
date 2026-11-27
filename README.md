# Private Multi-Business Management OS

A private command centre for running multiple companies alongside an isolated personal workspace.

---

## Tech Stack

- **Framework**: Next.js 16 (App Router, Turbopack, Cache Components, `proxy.ts`)
- **Language**: TypeScript + Zod
- **UI**: Tailwind CSS v4 + Radix UI + Lucide Icons
- **Backend & Auth**: Supabase (Invite-Only Auth, PostgreSQL, Row Level Security)
- **File Storage**: Cloudflare R2 (server-side presigned URLs; optional until credentials are added)

---

## Environment Configuration

Copy `.env.example` to `.env.local`:

```env
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
NEXT_PUBLIC_SITE_URL=http://localhost:3000

# Optional Cloudflare R2 private storage (server-only)
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET_NAME=
R2_ENDPOINT=
```

---

## Database Migrations

- `20261126000001` – `20261126000003`: Core auth/workspace/audit tables & RLS *(applied)*.
- `20261127000004` – `20261127000006`: People, UPI accounts, Projects, Obligations, Transactions, Leads, Tasks, Notes, Document Metadata & RLS *(created locally; preview with `npx supabase db push --remote --dry-run` before pushing)*.

---

## Running & Verifying Locally

```bash
npm install
npm run dev
```

Verification commands:

```bash
npx tsc --noEmit
npm run lint
npm run build
```
