/** Synthetic read-only role checks and safe psql error reporting. */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  adminConnection,
  loginFailure,
  loginStatus,
} from "./create-staging-login.mjs";

test("status uses verified staging session without a Worker password", async () => {
  const project = "s".repeat(20);
  const { admin } = adminConnection(
    `https://${project}.supabase.co`,
    `postgres://postgres.${project}:fake@aws-0-test.pooler.supabase.com:6543/postgres?sslrootcert=system`
  );
  assert.equal(admin.PGPORT, "5432");
  assert.equal(admin.PGSSLMODE, "verify-full");
  assert.equal(
    admin.PGSSLROOTCERT,
    resolve("config/supabase-prod-ca-2021.crt")
  );
  const state = await loginStatus(admin, (env, commands) => {
    assert.equal(env, admin);
    assert.equal(commands.length, 2);
    assert.equal(commands[0], "SET TRANSACTION READ ONLY");
    assert.match(commands[1], /^SELECT /);
    return "t|f|f";
  });
  assert.deepEqual(state, {
    admin_can_create_roles: true,
    role_exists: false,
    can_login: false,
  });
  assert.equal((await loginStatus(admin, () => "t|t|t")).can_login, true);
  await assert.rejects(
    loginStatus(admin, () => "synthetic-sensitive"),
    { message: "Unexpected role status result." }
  );
});

test("psql messages are reduced to fixed categories", () => {
  assert.equal(
    loginFailure("certificate verify failed synthetic-secret"),
    "TLS verification failed"
  );
  assert.equal(
    loginFailure("ERROR: role synthetic-secret already exists"),
    "role already exists"
  );
  assert.equal(
    loginFailure("password authentication failed for user synthetic-secret"),
    "authentication failed"
  );
  assert.equal(loginFailure("other synthetic-secret"), undefined);
});
