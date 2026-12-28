/** Exercise the read-only staging guard with synthetic values and no network or vault access. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  activeDeployment,
  checkOrigin,
  stagingProject,
  summarizeCloudflare,
} from "./targets.mjs";

const project = "s".repeat(20);
test("report only active deployment IDs and traffic shares", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const versions = [60, 40].map((percentage, i) => ({
    version_id: id.slice(0, -1) + (i + 2),
    percentage,
  }));
  const latest = { id, versions, author_email: "omit@example.invalid" };
  assert.deepEqual(activeDeployment({ deployments: [latest, {}] }), {
    deployment_id: id,
    versions,
  });
  assert.throws(() => activeDeployment({ deployments: [] }));
  assert.throws(() =>
    activeDeployment({
      deployments: [
        { id, versions: [{ version_id: "unexpected", percentage: 100 }] },
      ],
    })
  );
});
const host = `db.${project}.supabase.co`;
const origin = { host, user: "postgres", database: "postgres", port: 5432 };
const current = {
  id: "9514b1eccf354ebcb33d7ca490d5cbde",
  name: "tunetrees-staging-db",
  origin,
};

test("requires a hosted non-production project and matching direct or pooled database", () => {
  assert.equal(stagingProject(`https://${project}.supabase.co`), project);
  for (const url of [
    "https://pjxuonglsvouttihjven.supabase.co",
    "http://localhost:54321",
    `https://${project}.supabase.co.invalid`,
  ])
    assert.throws(() => stagingProject(url));
  assert.ok(checkOrigin(host, "postgres", project));
  assert.ok(
    checkOrigin(
      "aws-0-region.pooler.supabase.com",
      `postgres.${project}`,
      project
    )
  );
  assert.ok(
    !checkOrigin(
      "aws-0-region.pooler.supabase.com",
      `postgres.${project}x`,
      project
    )
  );
  assert.ok(!checkOrigin(`${host}.invalid`, "postgres", project));
});

test("distinguishes an absent configuration from a configured, uncached staging login", () => {
  const candidate = {
    name: "tunetrees-staging-sync",
    origin: { ...origin, user: "tunetrees_worker", password: "fake-password" },
    caching: { disabled: true },
  };
  assert.equal(summarizeCloudflare([current], project).candidate_exists, false);
  const summary = summarizeCloudflare([current, candidate], project);
  assert.equal(summary.existing_matches_staging, true);
  assert.equal(summary.candidate_matches, true);
  assert.ok(!JSON.stringify(summary).includes("fake-password"));
  assert.equal(
    summarizeCloudflare([current, candidate], "z".repeat(20))
      .existing_matches_staging,
    false
  );
  candidate.caching.disabled = false;
  assert.equal(
    summarizeCloudflare([current, candidate], project).candidate_matches,
    false
  );
});

test("mismatched staging database is rejected without leaking its URL", () => {
  const result = spawnSync(
    process.execPath,
    ["scripts/331/inspect.mjs", "database"],
    {
      encoding: "utf8",
      env: {
        SUPABASE_URL: `https://${project}.supabase.co`,
        DATABASE_URL:
          "postgresql://postgres:fake-password@db.other.supabase.co/postgres",
      },
    }
  );
  assert.equal(result.status, 1);
  assert.match(result.stdout, /match database to staging project/);
  assert.doesNotMatch(result.stdout + result.stderr, /fake-password|db\.other/);
});
