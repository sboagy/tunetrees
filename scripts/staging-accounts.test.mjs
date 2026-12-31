/** Exercise the staging login boundary with synthetic inputs and no services. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import bcrypt from "bcryptjs";
import {
  stagingAccountRows,
  stagingAccounts,
} from "./lib/staging-accounts.mjs";
import { projectRef } from "./refresh-staging-db.mjs";

const owner = randomUUID();
const tester = randomUUID();
const pattern = randomUUID();
const disabled = randomUUID();
const password = randomUUID();
const shared = randomUUID();
const invite = {
  id: owner,
  email: "person@example.org",
  method: "password",
  password,
};
const profiles =
  "COPY public.user_profile (name, id) FROM stdin;\n" +
  [owner, tester, disabled].map((id) => ["fixture", id].join("\t")).join("\n") +
  "\n\\.\n";
const demo = readFileSync("config/staging-whitelist.json", "utf8");

test("staging uses separate passwords, no Google password and disabled fallback accounts", () => {
  const accounts = stagingAccounts(
    demo,
    JSON.stringify([
      invite,
      { id: tester, email: "tester@example.org", method: "google" },
    ]),
    shared
  );
  const sql =
    profiles +
    'COPY "public"."rhythm_patterns" ("user_id") FROM stdin;\n' +
    [pattern, owner, "\\N", "\\."].join("\n");
  const { rows } = stagingAccountRows(sql, accounts);
  assert.ok(!rows.includes(password) && !rows.includes(shared));
  const users = new Map(
    rows
      .trimEnd()
      .split("\n")
      .map((row) => {
        const [id, address, kind, hash] = row.split("\t");
        return [id, { address, kind, hash }];
      })
  );
  assert.equal(users.size, JSON.parse(demo).length + 4);
  const alice = JSON.parse(demo).find(
    (t) => t.email === "alice.test@tunetrees.test"
  );
  assert.ok(bcrypt.compareSync(shared, users.get(alice.id).hash));
  assert.ok(bcrypt.compareSync(password, users.get(owner).hash));
  assert.ok(!bcrypt.compareSync(shared, users.get(owner).hash));
  assert.equal(users.get(tester).hash, "");
  assert.equal(users.get(tester).kind, "google");
  for (const id of [pattern, disabled]) {
    assert.equal(users.get(id).kind, "disabled");
    assert.ok(users.get(id).address.endsWith(".invalid"));
  }
});

test("rejects non-test fixtures, malformed invitations, duplicate IDs, email or shared passwords", () => {
  assert.throws(
    () => stagingAccounts(JSON.stringify([invite]), "[]", shared),
    /Only .test/
  );
  assert.throws(
    () => stagingAccounts("[]", "invalid", "fixture"),
    /JSON array/
  );
  for (const changes of [
    { password: shared },
    { method: "google" },
    { email: "bad\n@example.org" },
    { id: "bad" },
  ])
    assert.throws(() =>
      stagingAccounts("[]", JSON.stringify([{ ...invite, ...changes }]), shared)
    );
  const google = { id: tester, email: "another@example.org", method: "google" };
  for (const more of [
    { ...google, id: owner },
    { ...google, email: invite.email.toUpperCase() },
    { ...invite, id: tester, email: google.email },
  ]) {
    assert.throws(() =>
      stagingAccounts("[]", JSON.stringify([invite, more]), shared)
    );
  }
});

test("rejects missing invitees, unexpected Auth data and malformed ownership before restore", () => {
  const accounts = stagingAccounts("[]", JSON.stringify([invite]), shared);
  for (const sql of [
    "",
    profiles.replace(owner, randomUUID()),
    profiles.replace(owner, "bad"),
    profiles.replace("name, id", "name, wrong"),
    profiles.replace("\\.", ""),
    `${profiles}COPY auth.users (id) FROM stdin;\n\\.\n`,
  ]) {
    assert.throws(() => stagingAccountRows(sql, accounts));
  }
});

test("does not interpret a note beginning with COPY as another table", () => {
  const sql = `${profiles}COPY public.note (body) FROM stdin;\nCOPY this text\n\\.\n`;
  const { tables } = stagingAccountRows(sql, new Map());
  assert.deepEqual([...tables], ["user_profile", "note"]);
});

test("only accepts matching TLS projects with the dedicated production login", () => {
  const url = new URL(
    "postgres://tt_refresh_reader@db.source.supabase.co/postgres?sslmode=require"
  );
  url.password = randomUUID();
  const api = "https://source.supabase.co";
  assert.equal(projectRef(url.href, api, true), "source");
  assert.throws(() => projectRef(url.href, "https://target.supabase.co", true));
  url.username = "postgres";
  assert.throws(() => projectRef(url.href, api, true));
  url.hostname = "aws-0-us-east-1.pooler.supabase.com";
  url.username = "tt_refresh_reader.source";
  assert.equal(projectRef(url.href, api, true), "source");
  assert.throws(() => projectRef(url.href, "https://target.supabase.co", true));
  url.search = "";
  assert.throws(() => projectRef(url.href, api, true));
});
