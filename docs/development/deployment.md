# Deployment Guide

TuneTrees deploys to **Cloudflare Pages** as a static PWA with an optional **Cloudflare Worker** for sync operations.

## Architecture

```
User → Cloudflare Pages (Static SolidJS PWA)
           │
           ├── Direct: Supabase (Auth, Realtime)
           │
           └── Optional: Cloudflare Worker (Sync API)
                              │
                              └── Supabase PostgreSQL
```

## Prerequisites

- Cloudflare account
- Supabase project with schema deployed
- GitHub repository connected to Cloudflare Pages

For schema-changing releases, follow the [Supabase Schema Promotion Runbook](schema-promotion.md). Production promotion must apply migrations only after the exact SHA has passed the staging deployment proof gate, and before production Worker/Pages deploy.

## Pre-merge staging

In **Deploy Branch to Staging**, choose the reviewed branch under **Use
workflow from**. This selects the workflow YAML. Choose your feature branch
to exercise workflow edits, or `main` to use the existing workflow.
Set `deploy_ref` to the full 40-character SHA of the reviewed application
commit from any branch. A job without staging secrets verifies the checkout
first. Tags cannot supply the workflow.

Review both revisions before dispatch. The workflow checks out `refs/heads/main`
for the 1Password bootstrap, but the workflow YAML itself controls which steps
receive the staging token. Only allow trusted workflow branches in the GitHub
`staging` environment. Use environment reviewers for an independent approval
when needed. Keep `staging-refresh` and production restricted to `main`.

The About panel shows Staging for a staging build. If the workflow and
application commits differ, it shows Detached HEAD instead of attributing
the application to the workflow branch. Use the build SHA to verify the revision.

The workflow uses the existing staging database and can
apply migrations. It never requests a production refresh or creates promotion
proof. Only deploy reviewed code. The workflow loads the staging template
from trusted main. The selected revision can access resolved staging settings,
apply database migrations and use Worker runtime bindings. Review its migrations
and any triggers that could persist across the next refresh.

For a branch deployment, check that the schema and type checks, Worker deploy,
rhythm asset sync and CORS checks, Pages deploy, and staging smoke tests all
pass. If a step fails, fix the cause and rerun the branch workflow with the
reviewed SHA. If the fix changed the code, supply the new SHA.

## Staging from main

After branch testing, deploy from `main` through **CI - Tests** before
promoting to production. The staging deployment, database refresh and smoke
tests must succeed for the same commit in the same run attempt. If refresh
or smoke fails, fix the cause and select **Re-run all jobs**. Retrying only
the failed jobs cannot produce promotion proof.

See [Staging data and accounts](staging-refresh.md) for the separate main-only
refresh, invitation process, and checks required before promotion.

### Skip browser tests for one PR revision

End the latest PR commit message with `[skip-e2e]` on a line by itself
as shown below. CI reads that commit's message, independently of the PR
title, description and GitHub's temporary merge commit. A new commit without
the marker restores full testing. Quality checks, unit tests and independent
workflows still run. The four Playwright shards and offline PWA job are
skipped, including database checks inside those jobs.

PR runs never deploy to staging or qualify a revision for production.
Merging the PR through GitHub runs the full suite on `main`.

### Troubleshoot a deployment on main

Use `[skip-e2e]` for a deployment fix when you need a faster staging run.
**This still deploys to staging and refreshes its database.** The marker
applies to one push and does not change repository settings.

Put the marker on its own final line in the commit message, with a blank
line after the subject. For example, in VS Code Source Control enter

```text
🐛 Fix staging Worker session checks

[skip-e2e]
```

For pushes, [CI - Tests](../../.github/workflows/ci.yml) checks only the last
commit of a direct, non-force push to the existing `main` branch. That commit
must have exactly one parent. Merge commits, GitHub web-flow commits and
manual workflow runs ignore the marker.

| What to check in GitHub Actions | Expected result |
| --- | --- |
| Quality checks and unit tests | Pass |
| Run Playwright Tests (four shards) and Run PWA Offline Test | Skipped, including the local schema and goal seed checks in those jobs |
| Refresh validation, staging deployment, data refresh and staging smoke tests | Pass |
| Create successful staging Deployment record | Skipped, so this run cannot qualify the commit for production |

#### Return to full CI

- **For a new commit**, omit the marker and push to `main`. Even a
  documentation-only change triggers the full suite.
- **For the same commit**, while it is still at the tip of `main`, open
  **Actions → CI - Tests → Run workflow**, select `main` and leave
  **Diagnostics only** unchecked. **Re-run all jobs** on the original
  marked push repeats the bypass.

Before promoting, open **Verify refreshed staging** in the full run and
confirm **Create successful staging Deployment record** passed for the
exact commit you intend to deploy.

## Manual Production Promotion

Use this runbook to promote an already-verified staging build to production. Do not use it to introduce new code: the production deploy must use the exact `main` commit SHA that already passed the staging deploy job.

### Before You Start

- Confirm the `main` branch CI run for the target commit completed successfully, including the staging deploy, staging database refresh, staging smoke tests, and `Create successful staging Deployment record`.
- Treat staging as locked for this SHA while production promotion is running. Do not merge another deploy-bound change until the production workflow finishes or is explicitly abandoned.
- If the release includes Supabase migrations, confirm the schema compatibility review in `AGENTS.md` and [schema-promotion.md](schema-promotion.md) has been done. The production workflow applies migrations before deploying the Worker and Pages.
- Confirm the GitHub `production` environment has `OP_SERVICE_ACCOUNT_TOKEN` and that the 1Password production item values are current.

### Get The Exact SHA

1. Open GitHub → `sboagy/tunetrees` → Actions.
2. Open the successful `CI` run on `main` that deployed staging.
3. Copy the full 40-character commit SHA for that run. Do not use a branch name, short SHA, tag, or "latest main" by memory.
4. In the same CI run, open the `Create successful staging Deployment record` step and confirm it created a `success` status for environment `staging`.

Optional CLI verification:

```sh
DEPLOY_SHA=<40-character-sha>
gh api repos/sboagy/tunetrees/deployments \
  --method GET \
  -F environment=staging \
  -f sha="$DEPLOY_SHA" \
  -f task=verify-staging-refresh \
  --jq '.[] | {id, sha, ref, environment}'
```

Check that the latest status on a matching deployment is successful and links
to the successful main CI run for this SHA.

```sh
DEPLOYMENT_ID=<deployment-id>
gh api repos/sboagy/tunetrees/deployments/"$DEPLOYMENT_ID"/statuses \
  --jq '.[0] | {state, created_at, description, log_url}'
```

### Trigger Production

1. Open GitHub → `sboagy/tunetrees` → Actions → `Deploy Production`.
2. Select `Run workflow`.
3. Use branch `main`.
4. Set `deploy_sha` to the exact 40-character SHA that passed staging.
5. Start the workflow and review the production environment approval request.

Refresh is mandatory. If proof is missing or stale, rerun the full main staging
workflow. Older records without the `verify-staging-refresh` task cannot qualify.

### What The Workflow Does

In order, the workflow:

1. Validates the 40-character SHA and checks that it belongs to main's history.
2. Checks the staging verification record and the linked successful main CI run for that exact SHA.
3. Checks out TuneTrees at that exact SHA.
4. Installs app and Worker dependencies.
5. Resolves production secrets from `.env.prod.template` through 1Password.
6. Runs `npm run db:production:schema:push`.
7. Deploys the production Worker.
8. Builds the production Pages bundle.
9. Deploys Cloudflare Pages project `tunetrees-pwa` on branch `main`.
10. Verifies every generated JavaScript, CSS, and WASM asset through
    `https://tunetrees.com`, rejecting non-200 responses or incorrect MIME
    types before the deployment can be marked successful.
11. Runs production-safe Playwright smoke tests against the public hostname.
12. Writes the result to the GitHub job summary.

The workflow does not copy staging database data, staging R2 objects, or staging schema artifacts into production. Production database changes occur only through committed migrations applied by `db:production:schema:push`.

### After It Finishes

If the workflow succeeds:

- Open `https://tunetrees.com/`.
- Hard refresh or use a clean browser profile if service worker caching looks suspicious.
- Verify login.
- Verify sync reaches the production Worker.
- Verify rhythm playback and the R2-backed media paths that matter for the release.
- Check the workflow summary for the deployed SHA and production URL.

If the workflow fails before Worker/Pages deploy, production code was not promoted. Check the failing migration/preflight step before retrying.

If the workflow fails after Worker deploy but before Pages deploy, production may have a new Worker with the previous Pages bundle. Prefer fixing forward by rerunning the same SHA after resolving the cause. If needed, redeploy the prior known-good Worker.

If the workflow fails after Pages deploy, inspect production manually. Cloudflare Pages can roll back to a previous deployment from the Pages dashboard, but schema migrations are not automatically rolled back. For schema-related failures, follow the recovery guidance in [schema-promotion.md](schema-promotion.md).

## Cloudflare Pages Setup

### 1. Connect Repository

1. Go to Cloudflare Dashboard → Pages
2. Create new project → Connect to Git
3. Select `tunetrees` repository
4. Choose production branch (e.g., `main` or `feat/pwa1`)

### 2. Build Configuration

| Setting                | Value           |
| ---------------------- | --------------- |
| Framework preset       | None            |
| Build command          | `npm run build` |
| Build output directory | `dist`          |
| Root directory         | `/`             |

### 3. Environment Variables

Add in Cloudflare Pages settings:

```
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
VITE_WORKER_URL=https://tunetrees-sync-worker.your-subdomain.workers.dev

# Optional: enable client-side sync diagnostics logging (debug only)
# VITE_SYNC_DIAGNOSTICS=true
```

### 4. Deploy

Push to your production branch. Cloudflare auto-deploys.

## Cloudflare Worker (Optional)

The Worker handles sync operations with better performance and security.

### Worker Setup

```bash
cd worker
npm install
```

### Worker Secrets

⚠️ **CRITICAL**: The worker MUST have these secrets configured or it will fail with auth/media or CORS errors:

```bash
npx wrangler secret put SUPABASE_JWT_SECRET
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put DATABASE_URL
```

- `SUPABASE_JWT_SECRET`: From Supabase Dashboard → Settings → API → JWT Secret
- `SUPABASE_SERVICE_ROLE_KEY`: From Supabase Dashboard → Settings → API → service_role key
- `DATABASE_URL`: Supabase connection string (use "Session pooler" for Workers)

### Worker Storage Bindings

The note-media upload/view routes require the `TUNETREES_VAULT` R2 binding in
`worker/wrangler.toml`. Staging binds only `tunetrees-vault-staging`. The staging
preflight rejects extra vaults and production preview targets. Confirm the deployed
bindings after rollout. Roll back only to builds that preserve this isolation.
The staging smoke test checks authenticated misses and owner isolation without
writing files. It does not verify a successful upload or prove the deployed bindings.

Create the configured buckets before deploying if they do not already exist:

```bash
npx wrangler r2 bucket create tunetrees-vault
npx wrangler r2 bucket create tunetrees-vault-preview
npx wrangler r2 bucket create tunetrees-vault-staging
```

### Rhythm Asset R2 Sync

Staging rhythm playback uses a separate public R2 bucket when
`VITE_R2_AUDIO_BASE_URL` points at the staging rhythm asset URL. Keep the bucket
contents in sync from production with the Phase 4 helper:

```bash
npm run r2:rhythm-assets:sync:dry-run
npm run r2:rhythm-assets:sync:apply
```

Defaults:

- source bucket: `tunetrees-rhythm-assets`
- target bucket: `tunetrees-rhythm-assets-staging`
- credentials: `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, and
  `R2_SECRET_ACCESS_KEY` from `.env.staging.template`

The sync uses Cloudflare R2's S3-compatible API to list source objects, compare
target objects by size and ETag, and copy changed objects server-side without
downloading media through CI. It refuses to run if source and target buckets are
the same.

For a partial test run:

```bash
npm run r2:rhythm-assets:sync:dry-run -- --prefix audio/kits/bodhran/ --limit 5
```

### Worker Diagnostics (Optional)

The sync worker can emit extra diagnostics into the sync response when enabled.

- `SYNC_DIAGNOSTICS=true` enables worker-side `debug[]` lines.
- `SYNC_DIAGNOSTICS_USER_ID=<supabase auth uid>` optionally restricts diagnostics to a single user.

To see these worker diagnostics in your browser console, enable both:

- `VITE_SYNC_DIAGNOSTICS=true` (client)
- `SYNC_DIAGNOSTICS=true` (worker)

**Verify secrets are set**:

```bash
npx wrangler secret list
```

### Deploy Worker

```bash
cd worker
npx wrangler deploy
```

**Test deployment**:

```bash
# Health check
curl https://tunetrees-sync-worker.sboagy.workers.dev/health

# CORS preflight
curl -X OPTIONS \
  -H "Origin: https://tunetrees.com" \
  -H "Access-Control-Request-Method: POST" \
  -v \
  https://tunetrees-sync-worker.sboagy.workers.dev/api/sync
```

See [CORS Troubleshooting](../troubleshooting/cors-sync-worker.md) if you encounter CORS errors.

## Custom Domain

### Pages Domain

1. Cloudflare Dashboard → Pages → Your project → Custom domains
2. Add domain (e.g., `tunetrees.com`)
3. Update DNS to point to Cloudflare

### Worker Domain (Optional)

Workers get a `*.workers.dev` subdomain by default. For custom domain:

1. Add route in `wrangler.toml`
2. Or use Cloudflare dashboard → Workers → Routes

## Deployment Checklist

### Pre-Deployment

- [ ] All tests passing (`npm run test:e2e`)
- [ ] TypeScript compiles (`npm run typecheck`)
- [ ] Build succeeds (`npm run build`)
- [ ] Environment variables set in Cloudflare

### Post-Deployment

- [ ] Site loads at production URL
- [ ] Login works
- [ ] Data syncs correctly
- [ ] PWA installs on mobile

## Rollback

Cloudflare Pages keeps deployment history. To rollback:

1. Go to Pages → Your project → Deployments
2. Find previous working deployment
3. Click "..." → "Rollback to this deploy"

## Monitoring

### Cloudflare Analytics

Pages dashboard shows:

- Request counts
- Bandwidth usage
- Cache hit rates

### Worker Logs

```bash
cd worker
npx wrangler tail
```

Real-time logs from the Worker.

## Branch Deployments

Cloudflare Pages creates preview URLs for each branch:

```
main        → tunetrees.com (production)
feat/xyz    → feat-xyz.tunetrees-pwa.pages.dev (preview)
```

---

For local development setup, see [setup.md](setup.md).
