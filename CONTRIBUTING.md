# Contributing

Thanks for taking the time to improve Business OS.

## Before you start

- Check the existing documentation and open issues before starting duplicate work.
- Keep changes focused. Avoid mixing unrelated refactors with feature work.
- Never include real customer records, personal data, credentials, API keys, or production exports in commits or issue reports.
- For a security vulnerability, follow the private reporting guidance in [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Development workflow

1. Create a focused branch from the current `main` branch.
2. Install dependencies with `npm install`.
3. Configure a local `.env.local` using `.env.example`.
4. Make the smallest complete change that solves the problem.
5. Run the relevant checks:
   - `npx tsc --noEmit`
   - `npx eslint --max-warnings=0 .`
   - `npm run build`
6. Add or update tests when behaviour changes.
7. Open a pull request with the purpose, implementation notes, test results, and any database or security impact.

## Database and security changes

- Treat every Supabase migration as a production-impacting change.
- Review SQL, RLS policies, grants, triggers, and rollback behaviour before deployment.
- Do not run migrations against production as part of local development.
- Keep privileged service-role operations on the server.
- Validate authorization server-side; never rely only on hidden UI controls.
- Include audit-log behaviour and failure handling when changing privileged workflows.

## Pull requests

Use the repository pull-request template. Describe any manual setup, environment variables, migration order, and operational risks. Do not claim a check passed unless it was actually run.
