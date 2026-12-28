/** Simulate Cloudflare requests with synthetic vault values and no network. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { configure } from "./create-staging-hyperdrive.mjs";
import { credentials } from "./credentials.mjs";

const project = "s".repeat(20);
const values = {
  SUPABASE_URL: `https://${project}.supabase.co`,
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  HYPERDRIVE_TOKEN: "fake-token",
  WORKER_PASSWORD: "synthetic".repeat(5),
};
const original = {
  name: "tunetrees-staging-db",
  id: "9514b1eccf354ebcb33d7ca490d5cbde",
  origin: {
    database: "postgres",
    host: `db.${project}.supabase.co`,
    user: "postgres",
  },
};
const ok = (result) => Response.json({ success: true, result });

test("check reads only metadata and the scoped token", async () => {
  const refs = [];
  const check = credentials(
    "hyperdriveCheck",
    {
      OP_SERVICE_ACCOUNT_TOKEN: "ops_one",
      TT_STAGING_SERVICE_ACCOUNT_TOKEN: "ops_two",
    },
    (_cmd, [, ref], options) => {
      refs.push(ref);
      assert.equal(
        options.env.OP_SERVICE_ACCOUNT_TOKEN,
        ref.startsWith("op://TuneTrees-Private/") ? "ops_one" : "ops_two"
      );
      return { status: 0, stdout: "synthetic" };
    }
  );
  assert.equal(refs.length, 3);
  assert.equal(check.WORKER_PASSWORD, undefined);
  const summary = await configure(
    "--check",
    { ...values, WORKER_PASSWORD: undefined },
    async (_, options) => {
      assert.equal(options.method, "GET");
      assert.equal(options.body, undefined);
      return ok([original]);
    }
  );
  assert.equal(summary.state, "absent");
});

test("create once with direct origin, preserve TLS, verify read-back and avoid duplicates", async () => {
  const mtls = { sslmode: "verify-full", ca_certificate_id: "c".repeat(32) };
  const configs = [{ ...original, mtls }];
  const methods = [];
  const request = async (url, options) => {
    assert.ok(url.endsWith("/hyperdrive/configs"));
    assert.equal(options.redirect, "error");
    methods.push(options.method);
    if (options.method === "GET") return ok(configs);
    const body = JSON.parse(options.body);
    assert.deepEqual(body.origin, {
      host: original.origin.host,
      port: 5432,
      user: "tunetrees_worker",
      password: values.WORKER_PASSWORD,
      database: "postgres",
      scheme: "postgres",
    });
    assert.deepEqual(body.mtls, mtls);
    assert.equal(body.caching.disabled, true);
    delete body.origin.password;
    configs.push({ ...body, id: "b".repeat(32) });
    return ok(configs[1]);
  };
  const result = await configure("--create", values, request);
  assert.equal(result.state, "created");
  assert.doesNotMatch(JSON.stringify(result), /synthetic|fake-token/);
  assert.equal(
    (await configure("--create", values, request)).state,
    "existing"
  );
  assert.deepEqual(methods, ["GET", "POST", "GET", "GET"]);
});

test("wrong project and conflicting names stop before POST", async () => {
  for (const list of [
    [],
    [{ ...original, origin: { ...original.origin, host: "other" } }],
    [original, { name: "tunetrees-staging-sync" }],
  ]) {
    const methods = [];
    await assert.rejects(
      configure("--create", values, async (_, options) => {
        methods.push(options.method);
        return ok(list);
      })
    );
    assert.deepEqual(methods, ["GET"]);
  }
});

test("provider responses cannot echo passwords into diagnostics", async () => {
  await assert.rejects(
    configure("--create", values, async (_, options) =>
      options.method === "GET"
        ? ok([original])
        : Response.json(
            {
              success: false,
              errors: [{ code: 123, message: values.WORKER_PASSWORD }],
            },
            { status: 400 }
          )
    ),
    { message: "Creation failed (HTTP 400, Cloudflare code 123)." }
  );
});
