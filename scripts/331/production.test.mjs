/** Exercise both provisioning targets with synthetic values and mocked providers. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { configure } from "./create-hyperdrive.mjs";
import { connections } from "./create-login.mjs";
import { targetCredentials } from "./credentials.mjs";
import { mockOpPath } from "./op-fixture.mjs";
import { provisioningTarget, workerBinding } from "./targets.mjs";

const production = provisioningTarget("production");
const staging = provisioningTarget("staging");
const source = {
  TT_PRODUCTION_SERVICE_ACCOUNT_TOKEN: "ops_production",
  TT_STAGING_SERVICE_ACCOUNT_TOKEN: "ops_staging",
  OP_SERVICE_ACCOUNT_TOKEN: "ops_provision",
  OP_EXECUTABLE: mockOpPath,
};
const projectUrl = (target) => `https://${target.project}.supabase.co`;
const password = "synthetic".repeat(5);

function invoke(script, ...args) {
  return spawnSync(process.execPath, [`scripts/331/${script}.mjs`, ...args], {
    encoding: "utf8",
    env: {},
  });
}

test("commands reject missing or mixed targets before reading credentials", () => {
  for (const script of ["check", "create-login", "create-hyperdrive"]) {
    for (const args of [
      [],
      ["--create"],
      ["prod"],
      ["production", "staging"],
      ["production", "--create", "--check"],
    ]) {
      const result = invoke(script, ...args);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Usage:/);
      assert.equal(result.stdout, "");
    }
  }
  for (const script of [
    "check-staging",
    "create-staging-login",
    "create-staging-hyperdrive",
  ]) {
    assert.match(invoke(script, "production").stderr, /Usage:/);
  }
});

test("production uses its own token and the named provisioning item", () => {
  const refs = [];
  targetCredentials(
    production,
    "login",
    source,
    (cli, [action, ref], options) => {
      assert.equal(cli, mockOpPath);
      assert.equal(action, "read");
      refs.push(ref);
      assert.deepEqual(options.env, {
        OP_SERVICE_ACCOUNT_TOKEN:
          refs.length === 3 ? "ops_provision" : "ops_production",
      });
      return { status: 0, stdout: projectUrl(production) };
    }
  );
  assert.deepEqual(refs, [
    "op://TuneTrees-Production/shared-production/Supabase/SUPABASE_URL",
    "op://TuneTrees-Production/shared-production/Supabase/DATABASE_URL",
    "op://TuneTrees-Private/TuneTrees Production Worker/password",
  ]);
  assert.throws(
    () =>
      targetCredentials(
        production,
        "database",
        { ...source, TT_PRODUCTION_SERVICE_ACCOUNT_TOKEN: undefined },
        assert.fail
      ),
    /token-prompt production/
  );
});

test("crossed environments stop before any second lookup or database connection", () => {
  for (const [target, other] of [
    [production, staging],
    [staging, production],
  ]) {
    let reads = 0;
    assert.throws(
      () =>
        targetCredentials(target, "hyperdrive", source, () => {
          reads++;
          return { status: 0, stdout: projectUrl(other) };
        }),
      /reviewed/
    );
    assert.equal(reads, 1);
    const url = new URL(`postgres://db.${other.project}.supabase.co/postgres`);
    url.username = "postgres";
    url.password = password.slice(0, 16);
    assert.throws(
      () => connections(projectUrl(target), url.href, password, target),
      /does not match/
    );
    assert.throws(
      () => connections(projectUrl(other), url.href, password, target),
      /project check/
    );
    url.hostname = `db.${target.project}.supabase.co`;
    const { worker } = connections(
      projectUrl(target),
      url.href,
      password,
      target
    );
    assert.equal(worker.PGUSER, "tunetrees_worker");
    assert.equal(worker.PGSSLMODE, "verify-full");
  }
});

const values = {
  SUPABASE_URL: projectUrl(production),
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  HYPERDRIVE_TOKEN: "synthetic",
};
const rollback = {
  id: "541252cc94ca43cf83aa01ec4936726f",
  name: "tunetrees-hyperdrive",
  origin: {
    host: `db.${production.project}.supabase.co`,
    database: "postgres",
    user: "postgres",
  },
};
const ok = (result) => Response.json({ success: true, result });

test("Worker diagnostics identify unsafe overrides without disclosing values", () => {
  const live = {
    name: "HYPERDRIVE",
    type: "hyperdrive",
    id: production.original,
  };
  const check = (...bindings) =>
    workerBinding({ bindings }, [rollback], production);
  assert.throws(() => check(), /HYPERDRIVE missing/);
  assert.throws(() => check({ ...live, id: "sensitive" }), /ID does not match/);
  assert.throws(() => workerBinding({}, [rollback], production), /malformed/);
  assert.throws(
    () =>
      check(
        live,
        { name: "DATABASE_URL", text: "sensitive" },
        { name: "BYPASS_HYPERDRIVE", type: "secret_text", text: "sensitive" }
      ),
    {
      message:
        "DATABASE_URL present, BYPASS_HYPERDRIVE cannot be verified as false",
    }
  );
  assert.throws(
    () =>
      check(live, {
        name: "BYPASS_HYPERDRIVE",
        type: "plain_text",
        text: "true",
      }),
    /BYPASS_HYPERDRIVE enabled/
  );
});

test("only a reviewed ID can replace the production rollback binding", () => {
  const target = { ...production, id: null };
  const settings = (id) => ({
    bindings: [{ name: "HYPERDRIVE", type: "hyperdrive", id }],
  });
  const previous = settings(rollback.id);
  assert.equal(
    workerBinding(previous, [rollback], target).binding_matches_existing,
    true
  );
  const candidate = {
    name: target.candidateName,
    id: "c".repeat(32),
    origin: {
      ...rollback.origin,
      user: "tunetrees_worker",
      port: 5432,
      scheme: "postgres",
    },
    caching: { disabled: true },
  };
  const configs = [rollback, candidate];
  const reviewed = { ...target, id: candidate.id };
  const live = settings(candidate.id);
  assert.throws(() => workerBinding(live, configs, target));
  assert.throws(() => workerBinding(settings(staging.id), configs, reviewed));
  assert.throws(() => workerBinding(live, [...configs, candidate], reviewed));
  assert.equal(
    workerBinding(live, configs, reviewed).binding_matches_restricted,
    true
  );
  for (const override of [
    { name: "DATABASE_URL" },
    { name: "BYPASS_HYPERDRIVE", type: "plain_text", text: "true" },
  ]) {
    assert.throws(() =>
      workerBinding(
        { bindings: [...live.bindings, override] },
        configs,
        reviewed
      )
    );
  }
});

test("production checks are read-only and creation is idempotent with both projects present", async () => {
  const configs = [rollback, { name: staging.candidateName, id: staging.id }];
  const writes = [];
  const request = async (_, options) => {
    if (options.method === "GET") return ok(configs);
    writes.push(JSON.parse(options.body));
    const saved = { ...writes[0], id: "b".repeat(32) };
    configs.push(saved);
    return ok(saved);
  };
  assert.equal(
    (await configure("--check", values, request, production)).state,
    "absent"
  );
  assert.equal(writes.length, 0);
  for (const state of ["created", "existing"]) {
    const result = await configure(
      "--create",
      { ...values, WORKER_PASSWORD: password },
      request,
      production
    );
    assert.equal(result.state, state);
  }
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, "tunetrees-production-sync");
  assert.equal(writes[0].origin.host, rollback.origin.host);
  assert.equal(writes[0].origin.user, "tunetrees_worker");
  assert.equal(writes[0].caching.disabled, true);
});

test("production refuses to create against a staging rollback configuration", async () => {
  const requests = [];
  await assert.rejects(
    configure(
      "--create",
      { ...values, WORKER_PASSWORD: password },
      async (_, options) => {
        requests.push(options.method);
        return ok([
          {
            ...rollback,
            origin: {
              ...rollback.origin,
              host: `db.${staging.project}.supabase.co`,
            },
          },
        ]);
      },
      production
    ),
    /rollback snapshot/
  );
  assert.deepEqual(requests, ["GET"]);
});
