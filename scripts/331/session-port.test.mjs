/** Synthetic Supavisor routing checks. No vault or network access. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { connections } from "./create-staging-login.mjs";

const project = "s".repeat(20);
const origin = `https://${project}.supabase.co`;
const host = "aws-0-test.pooler.supabase.com";
const url = `postgres://postgres.${project}:fake@${host}:6543/postgres?sslmode=require`;
const password = "synthetic".repeat(5);

test("shared pooler login setup matches the explicit session route", () => {
  const pair = connections(origin, url, password);
  const session = connections(
    origin,
    url.replace(":6543/", ":5432/"),
    password
  );
  assert.equal(pair.useSessionPort, true);
  assert.equal(session.useSessionPort, false);
  for (const role of ["admin", "worker"]) {
    assert.deepEqual(pair[role], session[role]);
    assert.equal(pair[role].PGHOST, host);
    assert.equal(pair[role].PGPORT, "5432");
    assert.equal(pair[role].PGSSLMODE, "verify-full");
  }
});

test("session routing rejects unrelated hosts, projects, logins and ports", () => {
  for (const invalid of [
    url.replace(host, `${host}.invalid`),
    url.replace(project, "x".repeat(20)),
    url.replace("postgres.", "other."),
    url.replace(":6543/", ":6544/"),
  ])
    assert.throws(() => connections(origin, invalid, password));
});
