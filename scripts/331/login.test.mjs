/** Synthetic staging connection and command checks. No vault or network access. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { connections, provision } from "./create-staging-login.mjs";

const project = "s".repeat(20);
const origin = `https://${project}.supabase.co`;
const direct = `postgres://postgres:fake@db.${project}.supabase.co/postgres`;
const password = "synthetic".repeat(5);
const pair = connections(origin, direct, password);

test("reject wrong project, production, host override, transaction pool and invalid password", () => {
  for (const url of [
    direct.replace(project, "x".repeat(20)),
    `${direct}?host=other`,
    direct.replace("postgres:fake", "other:fake"),
    direct.replace(".co/", ".co:6543/"),
  ])
    assert.throws(() => connections(origin, url, password));
  const production = "pjxuonglsvouttihjven";
  assert.throws(() =>
    connections(
      origin.replace(project, production),
      direct.replace(project, production),
      password
    )
  );
  assert.throws(() => connections(origin, direct, `${password}\nextra`));
});

test("preserve session pooler routing and enforce TLS", () => {
  const url = `postgres://postgres.${project}:fake@aws-0-test.pooler.supabase.com/postgres?sslmode=require`;
  const { worker } = connections(origin, url, password);
  assert.equal(worker.PGUSER, `tunetrees_worker.${project}`);
  assert.equal(worker.PGSSLMODE, "verify-full");
  assert.equal(worker.PGPASSWORD, password);
});

test("creation sends password separately and verification uses only the new login", async () => {
  const calls = [];
  await provision("--create", pair, (...args) => calls.push(args));
  assert.equal(calls.length, 2);
  assert.equal(calls[0][2], password);
  assert.ok(calls[0][1].includes("\\password tunetrees_worker"));
  assert.ok(!calls[0][1].join(" ").includes(password));
  assert.equal(calls[1][0].PGUSER, "tunetrees_worker");
  assert.equal(calls[1][1][0], "SET TRANSACTION READ ONLY");
  const verify = [];
  await provision("--verify", pair, (...args) => verify.push(args));
  assert.deepEqual(verify, calls.slice(1));
});

test("stop on creation failure without attempting a reset or retry", async () => {
  let count = 0;
  await assert.rejects(
    provision("--create", pair, () => {
      count++;
      throw Error("duplicate");
    }),
    /duplicate/
  );
  assert.equal(count, 1);
});
