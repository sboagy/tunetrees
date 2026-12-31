/**
 * A directory match is a local FK parent. Only the group membership belongs
 * in the owner's outbox, including when the member is added again.
 */
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/sql-js";
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import codegen from "../../../oosync.codegen.config.json";
import { installSyncTriggers } from "../../../src/lib/db/install-triggers";
import { addGroupMember } from "../../../src/lib/db/queries/groups";
import {
  addTuneSetToSetlist,
  createSetlist,
  getVisibleSetlists,
} from "../../../src/lib/db/queries/setlists";
import { migrateSetlistOwnership } from "../../../src/lib/db/setlist-ownership";
import { repairPendingSetlistSyncStateInSqlite } from "../../../src/lib/sync/genre-filter";
import { reconcileGroupAccess } from "../../../src/lib/sync/group-access";
import { expectSqliteTriggerFailure } from "../../helpers/expected-console";
import { getTestSqlite } from "./sqlite-wasm-test-utils";

vi.mock("../../../src/lib/db/client-sqlite", () => ({ persistDb: vi.fn() }));
vi.mock("../../../src/lib/supabase/client", () => ({ supabase: {} }));

let raw: SqliteRawDatabase;
let db: ReturnType<typeof drizzle>;

beforeEach(async () => {
  raw = (await getTestSqlite()).createDatabase();
  for (const file of codegen.browserSqlite.migrationFiles) {
    for (const statement of readFileSync(file.slice(1), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) raw.exec(statement);
    }
  }
  db = drizzle(raw as never);
  raw.run("PRAGMA foreign_keys=ON");
  raw.run(
    "INSERT INTO user_profile(id,name,last_modified_at) VALUES ('owner','Owner','2026-01-01')"
  );
  raw.run(
    "INSERT INTO user_group(id,name,owner_user_ref,created_at,last_modified_at) VALUES ('band','Band','owner','2026-01-01','2026-01-01')"
  );
  installSyncTriggers(raw);
});
afterEach(() => raw.close());

it("upgrades a group list in place and permits a private list without losing child rows or uploads", async () => {
  raw.run(
    "INSERT INTO setlist(id,group_ref,name,created_at,last_modified_at) VALUES ('list','band','Band list','2026-01-01','2026-01-01')"
  );
  raw.run(
    "INSERT INTO tune_set(id,group_ref,name,set_kind,created_at,last_modified_at) VALUES ('set','band','Set','practice_set','2026-01-01','2026-01-01')"
  );
  raw.run(
    "INSERT INTO setlist_item(id,setlist_ref,item_kind,tune_set_ref,position,last_modified_at) VALUES ('item','list','tune_set','set',0,'2026-01-01')"
  );
  raw.run(
    "INSERT INTO event(id,name,group_ref,setlist_ref,created_at,last_modified_at) VALUES ('gig','Gig','band','list','2026-01-01','2026-01-01')"
  );
  const queue = () =>
    raw.exec("SELECT * FROM sync_push_queue ORDER BY id")[0].values;
  const before = queue();
  migrateSetlistOwnership(raw);
  migrateSetlistOwnership(raw);
  installSyncTriggers(raw);
  expect(queue()).toEqual(before);
  expect(
    raw.exec(
      "SELECT setlist_ref FROM event UNION ALL SELECT setlist_ref FROM setlist_item"
    )[0].values
  ).toEqual([["list"], ["list"]]);
  const personal = await createSetlist(db, "owner", {
    userRef: "owner",
    name: "Solo",
  });
  expect(
    raw.exec("SELECT row_id FROM sync_push_queue WHERE table_name='setlist'")[0]
      .values
  ).toContainEqual([personal.id]);
  expect(await getVisibleSetlists(db, "outsider")).toEqual([]);
  expect(raw.exec("PRAGMA foreign_keys")[0].values).toEqual([[1]]);
  expect(raw.exec("PRAGMA foreign_key_check")[0].values).toEqual([]);
});

it("preserves both setlist owners and rejects an ownerless list", () => {
  raw.run(
    "INSERT INTO setlist(id,user_ref,group_ref,name,created_at,last_modified_at) VALUES ('list','owner','band','Both','2026-01-01','2026-01-01')"
  );
  migrateSetlistOwnership(raw);
  // A failed CHECK skips this update and leaves both original owners intact.
  raw.run("UPDATE OR IGNORE setlist SET user_ref=NULL, group_ref=NULL");
  expect(raw.exec("SELECT user_ref,group_ref FROM setlist")[0].values).toEqual([
    ["owner", "band"],
  ]);
});

it("upgrades the earlier staging constraint without losing personal lists", () => {
  raw.run("DROP TABLE setlist");
  raw.run(`CREATE TABLE setlist (
    id TEXT PRIMARY KEY, group_ref TEXT, name TEXT, description TEXT,
    deleted INTEGER, created_at TEXT, sync_version INTEGER, last_modified_at TEXT,
    device_id TEXT, user_ref TEXT,
    CHECK ((group_ref IS NULL) <> (user_ref IS NULL))
  )`);
  raw.run(
    "INSERT INTO setlist VALUES ('mine',NULL,'Mine',NULL,0,'2026-01-01',1,'2026-01-01',NULL,'owner')"
  );
  migrateSetlistOwnership(raw);
  raw.run("UPDATE setlist SET group_ref='band' WHERE id='mine'");
  expect(raw.exec("SELECT user_ref,group_ref FROM setlist")[0].values).toEqual([
    ["owner", "band"],
  ]);
});

it("keeps the personal owner's pending setlist when group access ends", async () => {
  raw.run("UPDATE sync_trigger_control SET disabled=1");
  await addGroupMember(db, "band", "owner", "member");
  raw.run("UPDATE sync_trigger_control SET disabled=0");
  raw.run(
    "INSERT INTO setlist(id,user_ref,group_ref,name,created_at,last_modified_at) VALUES ('mine','member','band','Mine','2026-01-01','2026-01-01')"
  );
  reconcileGroupAccess(raw, "member", {
    subject: "member",
    groups: [],
    contacts: [],
  });
  expect(
    raw.exec(
      "SELECT status FROM sync_push_queue WHERE table_name='setlist' AND row_id='mine'"
    )[0].values
  ).toEqual([["pending"]]);
});

it("caches a directory match before inserting membership and queues only the membership", async () => {
  const row = await addGroupMember(db, "band", "owner", "new", "member", {
    profileName: "New member",
    profileEmail: "directory@example.invalid",
  });
  expect(
    raw.exec("SELECT name,email FROM user_profile WHERE id='new'")[0].values
  ).toEqual([["New member", null]]);
  expect(
    raw.exec("SELECT table_name,row_id FROM sync_push_queue")[0].values
  ).toEqual([["group_member", row.id]]);
  expect(raw.exec("PRAGMA foreign_key_check")[0].values).toEqual([]);
});

it("rolls back the cached parent and restores capture if membership fails", async () => {
  raw.run(
    "CREATE TRIGGER fail_member BEFORE INSERT ON group_member BEGIN SELECT RAISE(ABORT,'fixture failure'); END"
  );
  expectSqliteTriggerFailure('insert into "group_member"');
  await expect(addGroupMember(db, "band", "owner", "new")).rejects.toThrow(
    "fixture failure"
  );
  expect(
    raw.exec("SELECT id FROM user_profile WHERE id='new'")[0].values
  ).toEqual([]);
  raw.run("UPDATE user_profile SET name='Still captured' WHERE id='owner'");
  expect(
    raw.exec("SELECT table_name,row_id FROM sync_push_queue")[0].values
  ).toEqual([["user_profile", "owner"]]);
});

it("hides a departed group's setlist after local membership changes while preserving pending work", async () => {
  raw.run("UPDATE sync_trigger_control SET disabled=1");
  await addGroupMember(db, "band", "owner", "member", "admin");
  raw.run(
    "INSERT INTO user_group(id,name,owner_user_ref,created_at,last_modified_at) VALUES ('other','Other','member','2026-01-01','2026-01-01')"
  );
  await createSetlist(db, "member", { groupRef: "other", name: "Other" });
  expect(raw.exec("SELECT count(*) FROM sync_push_queue")[0].values).toEqual([
    [0],
  ]);
  raw.run("UPDATE sync_trigger_control SET disabled=0");
  const pending = await createSetlist(db, "member", {
    groupRef: "band",
    name: "Shared",
  });
  const names = async () =>
    (await getVisibleSetlists(db, "member")).map((row) => row.name);
  expect(await names()).toEqual(["Other", "Shared"]);
  expect(
    repairPendingSetlistSyncStateInSqlite(raw, "member").requeuedGroupCount
  ).toBe(0);
  for (const snapshot of [
    null,
    { subject: "member", groups: [] },
    { subject: "other", groups: [], contacts: [] },
  ]) {
    expect(reconcileGroupAccess(raw, "member", snapshot)).toBe(false);
    expect(await names()).toEqual(["Other", "Shared"]);
  }
  expect(
    reconcileGroupAccess(raw, "member", {
      subject: "member",
      groups: ["other"],
      contacts: ["member"],
    })
  ).toBe(true);
  expect(await names()).toEqual(["Other"]);
  expect(
    raw.exec("SELECT table_name,row_id,status FROM sync_push_queue")[0].values
  ).toEqual([["setlist", pending.id, "failed"]]);
});

it("keeps authorized contacts until the last group is gone and never queues redaction", async () => {
  raw.run("UPDATE sync_trigger_control SET disabled=1");
  await addGroupMember(db, "band", "owner", "member");
  raw.run(
    "UPDATE user_profile SET email='band@example.invalid',byos_storage_config='private',phone='123',avatar_url='avatar' WHERE id='owner'"
  );
  raw.run("UPDATE sync_trigger_control SET disabled=0");
  raw.run(
    "UPDATE user_profile SET email='self@example.invalid' WHERE id='member'"
  );
  const contact = () =>
    raw.exec(
      "SELECT name,email,phone,avatar_url,byos_storage_config FROM user_profile WHERE id='owner'"
    )[0].values;
  reconcileGroupAccess(raw, "member", {
    subject: "member",
    groups: ["second"],
    contacts: ["member", "owner"],
  });
  expect(contact()).toEqual([
    ["Owner", "band@example.invalid", "123", "avatar", null],
  ]);
  reconcileGroupAccess(raw, "member", {
    subject: "member",
    groups: [],
    contacts: [],
  });
  expect(contact()).toEqual([["Owner", null, null, null, null]]);
  expect(
    raw.exec("SELECT table_name,row_id,status FROM sync_push_queue")[0].values
  ).toEqual([["user_profile", "member", "pending"]]);
});

it("does not queue edits for a linked read-only set or its group", async () => {
  raw.run("UPDATE sync_trigger_control SET disabled=1");
  await addGroupMember(db, "band", "owner", "member");
  raw.run(
    "INSERT INTO tune_set(id,group_ref,name,set_kind,created_at,last_modified_at) VALUES ('linked','band','Linked','practice_set','2026-01-01','2026-01-01')"
  );
  raw.run(
    "INSERT INTO user_group(id,name,owner_user_ref,created_at,last_modified_at) VALUES ('other','Other','member','2026-01-01','2026-01-01')"
  );
  const list = await createSetlist(db, "member", {
    groupRef: "other",
    name: "Other",
  });
  raw.run("UPDATE sync_trigger_control SET disabled=0");
  const item = await addTuneSetToSetlist(db, list.id, "linked", "member");
  expect(
    raw.exec(
      "SELECT table_name,row_id FROM sync_push_queue ORDER BY table_name"
    )[0].values
  ).toEqual([
    ["setlist", list.id],
    ["setlist_item", item.id],
    ["user_group", "other"],
  ]);
});

it("preserves existing profile data and pending edits on reactivation", async () => {
  raw.run(
    "INSERT INTO user_profile(id,name,last_modified_at) VALUES ('known','Known','2026-01-01')"
  );
  raw.run(
    "INSERT INTO group_member(id,group_ref,user_ref,deleted,joined_at,last_modified_at) VALUES ('membership','band','known',1,'2026-01-01','2026-01-01')"
  );
  raw.run("DELETE FROM sync_push_queue");
  raw.run("UPDATE user_profile SET name='Personal edit' WHERE id='owner'");
  await addGroupMember(db, "band", "owner", "known", "member", {
    profileName: "Stale",
  });
  expect(
    raw.exec("SELECT name FROM user_profile WHERE id='known'")[0].values
  ).toEqual([["Known"]]);
  expect(
    raw.exec(
      "SELECT table_name,row_id FROM sync_push_queue ORDER BY table_name"
    )[0].values
  ).toEqual([
    ["group_member", "membership"],
    ["user_profile", "owner"],
  ]);
});
