/**
 * Check row-level security through local Supabase, independent of Worker sync.
 * Only setup and teardown use privileged access. Read back changes as owners.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { toolEnv } from "./lib/tool-env.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

// Match Auth fixture setup. CI has already exported the runner's local keys.
// Laptop templates can predate a local stack's current signing keys.
function settings() {
  if (process.env.CI) {
    return {
      API_URL: process.env.SUPABASE_URL,
      ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
      SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    };
  }
  try {
    const cli = resolveExecutable("supabase", process.env.SUPABASE_EXECUTABLE);
    return JSON.parse(
      execFileSync(cli, ["status", "--output", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: toolEnv(["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]),
      })
    );
  } catch {
    throw new Error("Cannot load local Supabase API settings.");
  }
}
const {
  API_URL: url,
  ANON_KEY: key,
  SERVICE_ROLE_KEY: serviceKey,
} = settings();
if (
  !/^http:\/\/(localhost|127\.0\.0\.1):54321\/?$/.test(url ?? "") ||
  !key ||
  !serviceKey ||
  key === serviceKey
) {
  throw new Error(
    "RLS tests require distinct local Supabase keys and port 54321."
  );
}
function client(apiKey = key) {
  return createClient(url, apiKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
const admin = client(serviceKey);
const cleanup = [];
let step = "create isolated accounts";

// Avoid dumping Auth responses, SQL details or connection information.
function check({ data, error }) {
  if (error) {
    const code = error.code;
    throw new Failure(
      /^[A-Z0-9_]{1,32}$/i.test(code ?? "") ? code : "request failed"
    );
  }
  return data;
}
class Failure extends Error {}

async function account(label) {
  step = `authenticate ${label}`;
  const db = client();
  const guest = label === "guest";
  let login;
  if (guest) {
    login = check(await db.auth.signInAnonymously());
    cleanup.push(() => admin.auth.admin.deleteUser(login.user.id));
  } else {
    const credentials = {
      email: `rls-${randomUUID()}@example.com`,
      password: `Aa1!${randomUUID()}`,
    };
    const { user } = check(
      await admin.auth.admin.createUser({ ...credentials, email_confirm: true })
    );
    cleanup.push(() => admin.auth.admin.deleteUser(user.id));
    login = check(await db.auth.signInWithPassword(credentials));
    assert.equal(login.user.id, user.id);
  }
  assert.ok(login.session);
  assert.equal(login.user.is_anonymous, guest);
  return { label, id: login.user.id, db };
}

async function seed(table, values, column = "id") {
  const id = randomUUID();
  step = `seed ${table}`;
  cleanup.push(() => admin.from(table).delete().eq(column, id));
  check(await admin.from(table).insert({ ...values, [column]: id }));
  return id;
}

async function visible(query, expected, column = "id") {
  const rows = check(await query);
  const compareIds = (a, b) => a.localeCompare(b);
  assert.deepEqual(
    rows.map((row) => row[column]).sort(compareIds),
    [...expected].sort(compareIds)
  );
}
async function denied(query) {
  const { error } = await query;
  assert.equal(error?.code, "42501");
}

const rhythm = "rhythm_patterns";
function pattern(user_id) {
  return {
    user_id,
    genre_id: "ITRAD",
    tune_type_id: "JigD",
    name: "RLS fixture",
    abc_string: "z",
  };
}
function trackedPattern(owner) {
  const id = randomUUID();
  cleanup.push(() => admin.from(rhythm).delete().eq("id", id));
  return { id, ...pattern(owner) };
}

async function rhythms(alice, bob, callers) {
  const shared = await seed(rhythm, pattern(null));
  const owners = new Map();
  for (const actor of [alice, bob]) {
    step = `${actor.label} inserts own rhythm`;
    const row = trackedPattern(actor.id);
    await visible(actor.db.from(rhythm).insert(row).select("id"), [row.id]);
    owners.set(actor, row.id);
  }
  const ids = [shared, ...owners.values()];
  for (const actor of callers) {
    step = `${actor.label} rhythm visibility`;
    const table = actor.db.from(rhythm);
    const expected = actor.id ? [shared] : [];
    if (owners.has(actor)) expected.push(owners.get(actor));
    await visible(table.select("id").in("id", ids), expected);
    const target = actor === alice ? bob : alice;
    step = `${actor.label} cannot insert for another owner or publish a shared rhythm`;
    await denied(table.insert(trackedPattern(target.id)));
    await denied(table.insert(trackedPattern(null)));
    const protectedIds = ids.filter((id) => id !== owners.get(actor));
    step = `${actor.label} cannot edit or delete protected rhythms`;
    await visible(
      table.update({ name: "unexpected" }).in("id", protectedIds).select("id"),
      []
    );
    await visible(table.delete().in("id", protectedIds).select("id"), []);
  }
  for (const [actor, id] of owners) {
    step = `${actor.label} verifies persisted rhythms`;
    const table = actor.db.from(rhythm);
    await visible(
      table.select("id").in("id", [id, shared]).eq("name", "RLS fixture"),
      [id, shared]
    );
    await denied(table.update({ user_id: null }).eq("id", id));
    await visible(table.update({ name: "edited" }).eq("id", id).select("id"), [
      id,
    ]);
    await visible(table.select("id").eq("id", id).eq("name", "edited"), [id]);
    await visible(table.delete().eq("id", id).select("id"), [id]);
    await visible(table.select("id").eq("id", id), []);
  }
  console.log("PASS rhythm ownership, sharing and persisted mutations");
}

async function verifyPracticeCleanupDenied(callers, repertoire, tune) {
  // SQL tests independently exercise populated history in a rollback transaction.
  // Here the API must reject both signatures before any owner check runs.
  for (const { label, db } of callers) {
    step = `practice cleanup RPC denial for ${label}`;
    await denied(
      db.rpc("e2e_clear_practice_record", { target_repertoire: repertoire })
    );
    await denied(
      db.rpc("e2e_delete_practice_record_by_tunes", {
        target_repertoire: repertoire,
        tune_ids: [tune],
      })
    );
  }
  console.log(
    "PASS practice cleanup RPC denial for owner, nonowners, guest and signed out"
  );
}

async function avatars(owner, other, guest) {
  const file = readFileSync(
    new URL("../public/avatars/flute.png", import.meta.url)
  );
  const options = { contentType: "image/png" };
  const name = `${randomUUID()}.png`;
  const path = `${owner.id}/${name}`;
  const previous = `${guest.id}/${name}`;
  const attempted = `${guest.id}/new-${name}`;
  const bucket = (db) => db.storage.from("avatars");
  const storage = bucket(owner.db);
  const visitor = bucket(guest.db);
  const privileged = bucket(admin);
  cleanup.push(() => privileged.remove([path, previous, attempted]));

  step = "registered avatar upload and replacement";
  check(await storage.upload(path, file, options));
  check(await storage.update(path, file, options));
  assert.equal(check(await storage.list(owner.id)).length, 1);
  assert.equal(check(await bucket(other.db).list(owner.id)).length, 0);
  step = "public avatar URL";
  const { data } = storage.getPublicUrl(path);
  const response = await fetch(data.publicUrl);
  assert.equal(response.status, 200);
  assert.ok(file.equals(Buffer.from(await response.arrayBuffer())));

  step = "guest cannot upload or manage an existing avatar";
  check(await privileged.upload(previous, file, options));
  const upload = await visitor.upload(attempted, file, options);
  assert.equal(Number(upload.error?.statusCode), 403);
  assert.equal(check(await visitor.list(guest.id)).length, 0);
  assert.ok((await visitor.update(previous, file, options)).error);
  assert.equal(check(await visitor.remove([previous])).length, 0);
  assert.equal(check(await privileged.list(guest.id)).length, 1);

  step = "registered avatar deletion";
  assert.equal(check(await storage.remove([path])).length, 1);
  assert.equal(check(await storage.list(owner.id)).length, 0);
  console.log("PASS avatar ownership, guest restrictions and public URLs");
}

async function verifyRoster(actor, groupId, expected) {
  const roster = actor.db.rpc("get_group_member_profiles", {
    p_group_id: groupId,
  });
  if (!actor.id) {
    await denied(roster);
    return;
  }
  await visible(roster, expected);
}

async function privateData(alice, bob, callers) {
  step = "seed profiles";
  const profiles = [alice.id, bob.id];
  cleanup.push(() => admin.from("user_profile").delete().in("id", profiles));
  check(
    await admin
      .from("user_profile")
      .upsert(profiles.map((id) => ({ id, name: "RLS fixture" })))
  );
  const tune = await seed("tune", {
    title: "RLS fixture",
    private_for: alice.id,
  });
  const repertoire = await seed(
    "repertoire",
    { user_ref: alice.id, name: "RLS fixture" },
    "repertoire_id"
  );
  await verifyPracticeCleanupDenied(callers, repertoire, tune);
  // Use a staged practice edit so cleanup never needs a history deletion bypass.
  const start = "2026-01-01T00:00:00Z";
  const entry = await seed("daily_practice_queue", {
    user_ref: alice.id,
    repertoire_ref: repertoire,
    tune_ref: tune,
    bucket: 1,
    order_index: 0,
    window_start_utc: start,
    window_end_utc: "2026-01-02T00:00:00Z",
    snapshot_coalesced_ts: start,
    generated_at: start,
  });
  step = "seed practice draft";
  cleanup.push(() =>
    admin.from("table_transient_data").delete().eq("tune_id", tune)
  );
  check(
    await admin.from("table_transient_data").insert({
      user_id: alice.id,
      tune_id: tune,
      repertoire_id: repertoire,
      queue_entry_id: entry,
      note_private: "draft",
    })
  );
  const reference = await seed("reference", {
    user_ref: alice.id,
    tune_ref: tune,
    ref_type: "audio",
    public: false,
    url: "https://example.invalid/fixture",
  });
  const asset = await seed("media_asset", {
    user_ref: alice.id,
    reference_ref: reference,
    storage_path: `${alice.id}/${reference}`,
    original_filename: "fixture.wav",
    content_type: "audio/wav",
    file_size_bytes: 1,
  });
  const group = await seed("user_group", {
    owner_user_ref: alice.id,
    name: "RLS fixture",
  });
  const member = await seed("group_member", {
    group_ref: group,
    user_ref: bob.id,
  });
  for (const actor of callers) {
    const { db, label } = actor;
    const owner = actor === alice;
    const belongs = owner || actor === bob;
    step = `${label} private profile`;
    await visible(
      db.from("user_profile").select("id").in("id", profiles),
      belongs ? [actor.id] : []
    );
    step = `${label} practice draft`;
    await visible(
      db.from("daily_practice_queue").select("id").eq("id", entry),
      owner ? [entry] : []
    );
    await visible(
      db.from("table_transient_data").select("tune_id").eq("tune_id", tune),
      owner ? [tune] : [],
      "tune_id"
    );
    step = `${label} media metadata`;
    await visible(
      db.from("media_asset").select("id").eq("id", asset),
      owner ? [asset] : []
    );
    step = `${label} group visibility`;
    await visible(
      db.from("user_group").select("id").eq("id", group),
      belongs ? [group] : []
    );
    await visible(
      db.from("group_member").select("id").eq("group_ref", group),
      belongs ? [member] : []
    );
    await verifyRoster(actor, group, belongs ? profiles : []);
  }
  console.log(
    "PASS profile, practice draft, media and group roster visibility"
  );
}

try {
  const alice = await account("Alice");
  const bob = await account("Bob");
  const outsider = await account("nonmember");
  const guest = await account("guest");
  const callers = [
    alice,
    bob,
    outsider,
    guest,
    { label: "signed out", db: client() },
  ];
  await rhythms(alice, bob, callers);
  await privateData(alice, bob, callers);
  await avatars(alice, bob, guest);
} catch (error) {
  const safe =
    error instanceof Failure || error instanceof assert.AssertionError;
  console.error(`FAIL ${step}`, safe ? error.message : "request failed");
  process.exitCode = 1;
} finally {
  for (const remove of cleanup.reverse()) {
    try {
      check(await remove());
    } catch {
      console.error("RLS fixture cleanup failed");
      process.exitCode = 1;
    }
  }
}
