/** Exercise libpq connection parsing with synthetic URLs and no database. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { databaseEnv } from "./lib/postgres-tools.mjs";

test("database options preserve literal plus, percent escapes and TLS settings", () => {
  const env = databaseEnv(
    "postgresql://user@localhost/db?password=a+b%2Bc%20d&sslmode=verify-full&sslrootcert=%2Ftmp%2Fca.pem"
  );
  assert.equal(env.PGPASSWORD, "a+b+c d");
  assert.equal(env.PGSSLMODE, "verify-full");
  assert.equal(env.PGSSLROOTCERT, "/tmp/ca.pem");
});

test("socket and IPv6 hosts reach the client without changing the target", () => {
  const socket = databaseEnv("postgresql:///db?host=%2Ftmp&user=fixture");
  assert.equal(socket.PGHOST, "/tmp");
  assert.equal(socket.PGUSER, "fixture");
  assert.equal(databaseEnv("postgres://%2Ftmp/db").PGHOST, "/tmp");
  assert.equal(databaseEnv("postgres://[::1]/db").PGHOST, "::1");
  assert.throws(() => databaseEnv("postgres://primary/db?host=other"));
  assert.throws(() => databaseEnv("postgres:///db"));
});

test("invalid inputs do not echo the supplied password", () => {
  assert.throws(
    () => databaseEnv("postgres://localhost/db?password=synthetic%00value"),
    (error) => !error.message.includes("synthetic")
  );
});
