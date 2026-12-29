# Development Setup Guide

Get TuneTrees running locally for development.

## Prerequisites

- **Node.js 26** (LTS)
- **npm** or **pnpm**
- **Git**
- **1Password CLI** with access to the appropriate development vault

## Quick Start

```bash
# Clone repository
git clone https://github.com/sboagy/tunetrees.git
cd tunetrees

# Install dependencies
npm install

# Install the Worker dependencies for local sync and credential tests
npm ci --prefix worker --ignore-scripts

# Configure 1Password access to the references in .env.local.template

# Start development server
npm run dev
```

Open http://localhost:5173 in your browser.

## Environment Variables

### Handling credentials

Run the npm commands from the repository root. They select the local, staging or production 1Password template. Keep secret values in the vault. Avoid shell tracing, command-line passwords, expanded connection strings and copied CLI errors. A command can reveal a password even when the vault delivered it safely.

- Use `scripts/run-with-env.mjs` with a named `--scope` when adding a credentialed command. Define the minimum keys in `scripts/lib/tool-env.mjs`. The unscoped form retains the parent environment for orchestration.
- Worker development accepts `--local` and uses the configured Supabase origin. Optional secrets are bound by name when present. Existing `worker/.dev.vars` can supply missing supported values. The launcher writes a temporary configuration with binding names and removes it on exit. It filters Wrangler output to readiness, process and exit information. Deployments send one secret at a time over standard input.
- Database clients receive only their selected connection. Include required TLS settings such as `sslmode=verify-full` and `sslrootcert` in the URI. The wrappers ignore shell `PG*` settings and supply native settings including `PGPASSWORD` to the individual client. A user with access to that process environment may still see it. Never export it globally. For schema checks supply `OOSYNC_DATABASE_URL` through the environment. See [schema promotion](schema-promotion.md#required-commands).
- Shared auth resets and backups require updated Rhizome scripts. Set `RHIZOME_REPO_PATH` to the trusted checkout when using multiple worktrees. Auth resets otherwise use the installed package. Use psql 15 or later for auth seeding. Staging refresh deletes its temporary dumps on completion or failure. Keep intentional backups private.
- Run `npm run test:credentials` for isolated checks using synthetic credentials and substitute commands. These tests need no vault, database, running Worker or deployment.

### Local database authorization checks

With the shared local Supabase stack running and TuneTrees migrations and seeds applied, run `npm run test:rls`. The suite obtains local API settings from `supabase status` or the CI bootstrap and accepts only localhost or 127.0.0.1 on HTTP port 54321. Anonymous sign-in must be enabled. No browser, Worker or database reset is needed.

The suite creates temporary Auth accounts and synthetic rows, then removes them in reverse dependency order. It checks rhythm pattern ownership, private practice drafts and media metadata, direct profile access and group roster sharing. CI runs it once on Playwright shard 1 before browser setup. Other shards run in parallel.

The API tests also check that signed-out callers, authenticated owners, other users and anonymous Auth sessions cannot invoke either practice cleanup RPC. The database tests run in a rollback transaction on local PostgreSQL at `127.0.0.1:54322`. They verify the grants, the disabled functions, exact selection of synthetic records and the ordinary deletion trigger.

Practice history cleanup is for E2E fixtures only. Use [practice-cleanup.ts](../../e2e/helpers/practice-cleanup.ts) from the Node runner. It checks the local Supabase Docker database and Rhizome's seeded test identities, locks the owned repertoires and enables deletion only within that transaction. An empty tune selection deletes nothing. Keep privileged settings out of the browser. Neither the app nor the Worker calls the disabled functions, including during a rolling deployment. Keep their signatures until a later release retires older test runners.

After applying migration `20261227120000_worker_isolation.sql` on a fresh
local stack, run `node scripts/setup-local-sync-role.mjs` once. This permits
the local PostgreSQL login to assume `tunetrees_sync` without inheriting it.
Both CI jobs that start a local Worker do this after seeding.

Run `npm run test:db:sharing` against the same local stack to exercise group
ownership, admin and member permissions, private practice and loss of one of
two memberships. The test connects directly to local PostgreSQL on
`127.0.0.1:54322`, seeds synthetic records, switches between `tunetrees_sync` and `authenticated` with
per-user claims and rolls the transaction back. It checks database behavior
independently of Worker authentication. CI runs it on shard 1 after `test:rls`.

Run `npm run test:db:worker-isolation` for signed in-process requests through
the actual handler. It uses disposable local rows and removes them on exit.
Expect log messages for a deliberately invalid test signature and a denied
setlist upload after removal. Check the exit code and final PASS line.

### Browser settings

Treat every `VITE_` value as public. Keep service role keys, database URLs and OAuth client secrets out of these settings. Example public settings for local development are shown below.

```env
# Supabase Configuration (required)
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=your-anon-key

# Local Worker for sync
VITE_WORKER_URL=http://localhost:8787

# Optional: Sync debugging / diagnostics
# VITE_SYNC_DEBUG=true
# VITE_SYNC_DIAGNOSTICS=true
```

If you enable `VITE_SYNC_DIAGNOSTICS=true`, you’ll get compact `[SyncDiag]` logs in the browser console.
To include worker-side diagnostics in those logs, also set `SYNC_DIAGNOSTICS=true` for the worker (see deployment guide).

### Getting Supabase Credentials

1. Create account at [supabase.com](https://supabase.com)
2. Create new project
3. Go to Settings → API
4. Copy "Project URL" and "anon public" key

## Development Commands

```bash
# Development
npm run dev           # Start dev server (http://localhost:5173)
npm run build         # Production build
npm run preview       # Preview production build

# Code Quality
npm run typecheck     # TypeScript type checking
npm run lint          # ESLint
npm run format        # Prettier formatting

# Testing
npm run test          # Unit tests (Vitest)
npm run test:e2e      # E2E tests (Playwright)
npm run test:e2e:headed  # E2E tests with browser UI
```

## Local SonarQube scans

Install the standalone [SonarScanner CLI](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/scanners/sonarscanner-cli)
for your platform and add its `bin` directory to `PATH`. Verify the installation
with `sonar-scanner --version`. This is a separate prerequisite for local scans;
`npm install` does not install the scanner.

Run `npm run sonar:scan` for the current branch or `npm run sonar:scan:pr` for its
open pull request. These commands still load `SONAR_TOKEN` through
`.env.sonar.template` and use `sonar-project.properties` for the project and Cloud
endpoint. The existing `sonar:scan-and-fetch` commands also work with the CLI.
Both local variables, `SONAR_TOKEN` and `SONARQUBE_TOKEN`, reference
`op://TuneTrees-Dev/sonar/terminal-cli`. CI uses the SonarSource scan action
and reads the GitHub Actions secret `SONAR_TOKEN`. Its designated 1Password
source is `op://TuneTrees-Dev/sonar/github_actions_token`. Keep that reference
out of the local template.

The npm `@sonar/scan` wrapper was removed to eliminate its vulnerable `node-forge`
dependency. Use the standalone CLI rather than reinstalling the npm wrapper.

## Project Structure

```
tunetrees/
├── src/
│   ├── components/     # SolidJS components
│   ├── routes/         # Page components (file-based routing)
│   ├── lib/
│   │   ├── auth/       # Authentication context
│   │   ├── db/         # Database client & queries
│   │   ├── sync/       # Sync engine
│   │   └── services/   # Business logic
│   └── assets/         # Static assets
├── drizzle/            # Database schema
├── e2e/                # E2E tests (Playwright)
├── tests/              # Unit tests (Vitest)
├── worker/             # Cloudflare Worker (sync API)
└── docs/               # Documentation
```

## Database Setup

TuneTrees uses two databases:
- **SQLite WASM** (browser) - Local offline storage
- **PostgreSQL** (Supabase) - Cloud sync & backup

### Local Development

The app uses SQLite WASM in the browser. No local database setup needed!

On first load:
1. Empty SQLite database created in memory
2. Schema applied via Drizzle migrations
3. Data synced from Supabase (if logged in)
4. Persisted to IndexedDB

### Reset Local Database

In browser DevTools console:
```javascript
indexedDB.deleteDatabase('tunetrees-storage')
```

Then refresh the page.

## Running Tests

### Unit Tests

```bash
npm run test           # Run once
npm run test -- --watch  # Watch mode
```

### E2E Tests

```bash
# Headless
npm run test:e2e

# With browser UI
npm run test:e2e:headed

# Debug mode
npm run test:e2e:debug
```

E2E tests require the dev server running (`npm run dev`).

## Code Style

- **TypeScript:** Strict mode, no `any` types
- **Components:** SolidJS (not React!)
- **Formatting:** Prettier (auto-format on save)
- **Linting:** ESLint with SolidJS rules

### Pre-commit Checklist

```bash
npm run typecheck && npm run lint && npm run format && npm run test
```

## Troubleshooting

## oosync dependency workflow

For the supported multi-repo workflow (pinned dependency updates, local linking, and CI behavior), see:

- `docs/development/oosync-workflow.md`

### "Cannot find module" errors
```bash
rm -rf node_modules
npm install
```

### Port 5173 in use
```bash
# Kill existing process
lsof -ti:5173 | xargs kill
# Or use different port
npm run dev -- --port 3000
```

### TypeScript errors after schema change
```bash
npm run db:generate  # Regenerate Drizzle types
```

---

See [Architecture](architecture.md) for system design details.
