/** Check that staging setup diagnoses invalid inputs without echoing any values. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { connections } from "./create-staging-login.mjs";

test("staging login validation identifies the rejected field without secret values", () => {
  const project = "s".repeat(20);
  const origin = `https://${project}.supabase.co`;
  const password = "synthetic-worker".repeat(3);
  const fixture = new URL(`postgres://db.${project}.supabase.co/postgres`);
  fixture.username = "postgres";
  fixture.password = "synthetic-admin";
  const url = fixture.href;
  for (const [connection, worker, expected] of [
    [url.replace(".co/", ".co:6543/"), password, /port 6543/],
    [url.replace("//postgres:", "//other:"), password, /administrator login/],
    [`${url}?unexpected=synthetic-value`, password, /unsupported/],
    [url.replace(project, "x".repeat(20)), password, /staging project/],
    [url, "synthetic-short", /32–100/],
    [url.replace("synthetic-admin", password), password, /distinct/],
    ["synthetic-invalid", password, /format/],
  ]) {
    assert.throws(
      () => connections(origin, connection, worker),
      (error) => {
        assert.match(error.message, expected);
        assert.doesNotMatch(
          error.message,
          /synthetic|postgres:\/\/|supabase\.co/
        );
        return true;
      }
    );
  }
});
