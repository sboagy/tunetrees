/** Exercise vault selection with a fake CLI. Never use the caller's credentials. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { credentials } from "./credentials.mjs";
import { mockOpPath } from "./op-fixture.mjs";

const staging = {
  TT_STAGING_SERVICE_ACCOUNT_TOKEN: "ops_staging",
  OP_EXECUTABLE: mockOpPath,
};
const both = {
  ...staging,
  OP_SERVICE_ACCOUNT_TOKEN: "ops_provision",
  OP_CONNECT_HOST: "ignore",
  OP_CONNECT_TOKEN: "ignore",
};

test("missing or duplicated credentials stop before calling op", () => {
  let calls = 0;
  const unexpected = () => {
    calls++;
    throw Error();
  };
  for (const source of [
    {},
    staging,
    { OP_SERVICE_ACCOUNT_TOKEN: "ops_fake" },
    { ...staging, OP_SERVICE_ACCOUNT_TOKEN: "ops_staging" },
  ]) {
    for (const mode of ["cloudflare", "login"])
      assert.throws(
        () => credentials(mode, source, unexpected),
        /token-prompt/
      );
  }
  for (const mode of ["database", "deployment"])
    assert.throws(() => credentials(mode, {}, unexpected), /token-prompt/);
  assert.equal(calls, 0);
});

test("each lookup gets only its vault token and only the requested fields are returned", () => {
  for (const [mode, keys] of Object.entries({
    database: ["SUPABASE_URL", "DATABASE_URL"],
    deployment: [
      "SUPABASE_URL",
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
    ],
    login: ["SUPABASE_URL", "DATABASE_URL", "WORKER_PASSWORD"],
    cloudflare: [
      "SUPABASE_URL",
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
      "HYPERDRIVE_TOKEN",
    ],
  })) {
    const refs = [];
    const result = credentials(
      mode,
      ["database", "deployment"].includes(mode) ? staging : both,
      (cmd, [action, ref], options) => {
        assert.equal(cmd, mockOpPath);
        assert.equal(action, "read");
        assert.match(ref, /^op:\/\/TuneTrees-(Staging|Private)\//);
        refs.push(ref);
        assert.deepEqual(options.env, {
          OP_SERVICE_ACCOUNT_TOKEN: ref.startsWith("op://TuneTrees-Staging/")
            ? "ops_staging"
            : "ops_provision",
        });
        return { status: 0, stdout: "synthetic\n" };
      }
    );
    assert.deepEqual(Object.keys(result), keys);
    assert.equal(refs.length, keys.length);
    if (mode === "login")
      assert.match(
        refs.at(-1),
        /TuneTrees-Private\/TuneTrees Staging Worker\/password$/
      );
    if (mode === "cloudflare")
      assert.match(
        refs.at(-1),
        /TuneTrees-Private\/TuneTrees Hyperdrive Provisioning\/password$/
      );
    assert.ok(!JSON.stringify(result).includes("ops_"));
  }
});

test("rejects a relative CLI override before reading any field", () => {
  assert.throws(
    () => credentials("login", { ...both, OP_EXECUTABLE: "./op" }, assert.fail),
    /OP_EXECUTABLE/
  );
});

test("a rejected token cannot trigger desktop retry or echo subprocess output", () => {
  let calls = 0;
  assert.throws(
    () =>
      credentials("login", both, () => {
        calls++;
        return { status: 1, stdout: "sensitive", stderr: "sensitive" };
      }),
    {
      message:
        "Unable to read SUPABASE_URL from TuneTrees-Staging. Check the service account and item.",
    }
  );
  assert.equal(calls, 1);
});
