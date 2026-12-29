/** Deployment gates use checked-in bindings and synthetic connection strings only. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  connection,
  verifyTarget,
} from "../../worker/scripts/prepare-role.mjs";
import { checkBinding, workerTargets } from "../lib/worker-target.mjs";

test("staging must use only the reviewed Hyperdrive under the expected binding", () => {
  verifyTarget("staging");
  const { name, id } = workerTargets.staging;
  const binding = { binding: "HYPERDRIVE", id };
  for (const hyperdrive of [
    [],
    [binding, binding],
    [{ ...binding, binding: "OTHER" }],
    [{ ...binding, id: "9514b1eccf354ebcb33d7ca490d5cbde" }],
    [{ ...binding, id: "541252cc94ca43cf83aa01ec4936726f" }],
  ]) {
    assert.throws(() => checkBinding("staging", { name, hyperdrive }));
  }
  assert.throws(() =>
    checkBinding("staging", {
      name,
      hyperdrive: [binding],
      vars: { BYPASS_HYPERDRIVE: "true" },
    })
  );
  assert.throws(() =>
    checkBinding("production", {
      name: workerTargets.production.name,
      hyperdrive: [
        { binding: "HYPERDRIVE", id: "541252cc94ca43cf83aa01ec4936726f" },
      ],
    })
  );
  if (workerTargets.production.id) verifyTarget("production");
  else assert.throws(() => verifyTarget("production"), /not been provisioned/);
});

test("only a matching project login reaches the session pooler with verified TLS", () => {
  const { project } = workerTargets.staging;
  const source = {
    SUPABASE_URL: `https://${project}.supabase.co`,
    DATABASE_URL: `postgres://postgres.${project}:synthetic@aws-1-test.pooler.supabase.com:6543/postgres?sslmode=require`,
  };
  const options = connection("staging", source);
  assert.equal(options.port, 5432);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.ssl.servername, options.host);
  assert.throws(() => connection("production", source));
  for (const url of [
    source.DATABASE_URL.replace(project, "other"),
    source.DATABASE_URL.replace("postgres.", "other."),
    `${source.DATABASE_URL}&host=other`,
  ])
    assert.throws(() =>
      connection("staging", { ...source, DATABASE_URL: url })
    );
});

test("both real deploy commands require successful scoped preparation before secret uploads", () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL("../../worker/package.json", import.meta.url), "utf8")
  );
  for (const target of ["staging", "production"]) {
    const [prepare, deploy] = scripts[`deploy:${target}`].split(" && ");
    assert.ok(
      prepare.endsWith(
        `--scope=schema -- node ./scripts/prepare-role.mjs ${target} --apply`
      )
    );
    assert.ok(
      deploy.endsWith(
        `--scope=${target} -- node ./scripts/deploy.mjs ${target}`
      )
    );
  }
  assert.ok(!scripts["deploy:staging:dry-run"].includes("--apply"));
});
