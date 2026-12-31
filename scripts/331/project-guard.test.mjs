/** Exercise project pinning with fake vault reads and no network access. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { workerTargets } from "../lib/worker-target.mjs";
import { stagingCredentials } from "./credentials.mjs";
import { mockOpPath } from "./op-fixture.mjs";

const source = {
  OP_EXECUTABLE: mockOpPath,
  TT_STAGING_SERVICE_ACCOUNT_TOKEN: "ops_staging",
  OP_SERVICE_ACCOUNT_TOKEN: "ops_provisioning",
};

test("an unrelated Supabase project stops staging before any secret lookup", () => {
  for (const mode of [
    "login",
    "hyperdrive",
    "database",
    "deployment",
    "cloudflare",
    "hyperdriveCheck",
  ]) {
    const refs = [];
    const read = (_, [, ref]) => {
      refs.push(ref);
      return { status: 0, stdout: `https://${"s".repeat(20)}.supabase.co` };
    };
    assert.throws(
      () => stagingCredentials(mode, source, read),
      /reviewed staging project/
    );
    assert.deepEqual(refs, [
      "op://TuneTrees-Staging/shared-staging/Supabase/SUPABASE_URL",
    ]);
  }
});

test("the reviewed staging project permits the requested fields", () => {
  const url = `https://${workerTargets.staging.project}.supabase.co`;
  const values = stagingCredentials("database", source, (_, [, ref]) => ({
    status: 0,
    stdout: ref.endsWith("/SUPABASE_URL") ? url : "fixture",
  }));
  assert.deepEqual(values, { SUPABASE_URL: url, DATABASE_URL: "fixture" });
});
