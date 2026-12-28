/** Verify CA handling without reaching Cloudflare or 1Password. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { configure } from "./create-staging-hyperdrive.mjs";

const project = "s".repeat(20);
const values = {
  SUPABASE_URL: `https://${project}.supabase.co`,
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  HYPERDRIVE_TOKEN: "fake-token",
  WORKER_PASSWORD: randomUUID(),
};

async function provision(mode, ca) {
  const original = {
    name: "tunetrees-staging-db",
    id: "9514b1eccf354ebcb33d7ca490d5cbde",
    origin: {
      database: "postgres",
      host: `db.${project}.supabase.co`,
      user: "postgres",
    },
    mtls: { sslmode: "verify-full", ca_certificate_id: ca },
  };
  const configs = [original];
  const result = await configure(mode, values, async (_, options) => {
    if (options.method === "GET")
      return Response.json({ success: true, result: configs });
    const created = { ...JSON.parse(options.body), id: "c".repeat(32) };
    configs.push(created);
    return Response.json({ success: true, result: created });
  });
  return { state: result.state, mtls: configs[1]?.mtls };
}
test("preserves compact and UUID CA IDs when cloning a verified origin", async () => {
  const id = randomUUID();
  for (const ca of [id, id.replaceAll("-", "")]) {
    assert.equal((await provision("--check", ca)).state, "absent");
    assert.deepEqual(await provision("--create", ca), {
      state: "created",
      mtls: { sslmode: "verify-full", ca_certificate_id: ca },
    });
  }
  await assert.rejects(
    provision("--create", id.replace("-", "")),
    /TLS settings/
  );
});
