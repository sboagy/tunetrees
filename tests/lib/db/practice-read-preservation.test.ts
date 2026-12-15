/**
 * Use a real local SQLite schema to check that reading practice data and
 * maintaining catalog views preserve queue entries, drafts and pending work.
 */

import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/sql-js";
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import codegenConfig from "../../../oosync.codegen.config.json";
import { initializeViews, recreateViews } from "../../../src/lib/db/init-views";
import { installSyncTriggers } from "../../../src/lib/db/install-triggers";
import { getPracticeList } from "../../../src/lib/db/queries/practice";
import { purgeLocalCatalogForGenres } from "../../../src/lib/db/queries/user-genre-selection";
import { clearPracticeEvaluationDraft } from "../../../src/lib/goals/staging";
import { expectSqliteTriggerFailure } from "../../helpers/expected-console";
import { getTestSqlite } from "./sqlite-wasm-test-utils";

vi.mock("../../../src/lib/db/client-sqlite", () => ({
  persistDb: vi.fn(),
  getSqliteInstance: async () => raw,
}));

let raw: SqliteRawDatabase;
let db: ReturnType<typeof drizzle>;
const monday = "2026-11-23T00:00:00";
const thursday = "2026-11-26T00:00:00";

beforeEach(async () => {
  raw = (await getTestSqlite()).createDatabase();
  for (const file of codegenConfig.browserSqlite.migrationFiles) {
    for (const statement of readFileSync(file.slice(1), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) raw.exec(statement);
    }
  }
  // The runtime adapter implements the sql.js boundary used by Drizzle.
  db = drizzle(raw as never);
  await initializeViews(db);
  installSyncTriggers(raw);
  raw.run(
    "INSERT INTO user_profile (id, last_modified_at) VALUES ('owner', ?), ('other', ?)",
    [monday, monday]
  );
  raw.run(
    `INSERT INTO repertoire (repertoire_id, user_ref, last_modified_at)
    VALUES ('rep', 'owner', ?), ('other-rep', 'owner', ?), ('foreign', 'other', ?)`,
    [monday, monday, monday]
  );
  raw.run(
    "INSERT INTO tune (id, title, last_modified_at) VALUES ('tune', 'Test tune', ?)",
    [monday]
  );
  raw.run(
    `INSERT INTO repertoire_tune (tune_ref, repertoire_ref, last_modified_at)
    VALUES ('tune', 'rep', ?)`,
    [monday]
  );
  for (const [id, owner, rep] of [
    ["monday-entry", "owner", "rep"],
    ["other-entry", "owner", "other-rep"],
    ["foreign-entry", "other", "foreign"],
  ])
    raw.run(
      `INSERT INTO daily_practice_queue
    (id, user_ref, repertoire_ref, tune_ref, window_start_utc, window_end_utc,
     bucket, order_index, snapshot_coalesced_ts, generated_at, last_modified_at)
    VALUES (?, ?, ?, 'tune', ?, ?, 1, 0, ?, ?, ?)`,
      [id, owner, rep, monday, thursday, monday, monday, monday]
    );
  raw.run(`INSERT INTO table_transient_data
    (user_id, tune_id, repertoire_id, recall_eval, practiced, note_private,
     note_public, purpose, last_modified_at, sync_version,
     predecessor_fingerprint, calculation_config_hash, practice_record_id, queue_entry_id)
    VALUES ('owner', 'tune', 'rep', 'good', '2026-11-22T22:30:00',
      'private text', 'public text', 'retain purpose',
      '2026-11-22T22:30:00', 7, 'predecessor', 'config', 'pending-event','monday-entry'),
      ('owner', 'tune', 'other-rep', 'easy', NULL, NULL, NULL, NULL,
       '2026-11-20T12:00:00', 2, NULL, NULL, 'other-event','other-entry'),
      ('other', 'tune', 'foreign', 'hard', NULL, NULL, NULL, NULL,
       '2026-11-20T12:00:00', 3, NULL, NULL, 'foreign-event','foreign-entry')`);
  raw.run(
    `INSERT INTO note (id, tune_ref, user_ref, note_text, last_modified_at)
    VALUES ('saved-note', 'tune', 'owner', 'Saved Notes-panel text', ?)`,
    [monday]
  );
});

afterEach(() => raw.close());

function snapshot() {
  return raw.exec(`SELECT * FROM table_transient_data
    ORDER BY user_id, repertoire_id, tune_id`);
}

describe("practice reads preserve unsubmitted data", () => {
  it.each([
    ["its own window with an older draft", monday, 1],
    ["an empty future window", thursday, 0],
    ["a space-formatted selected window", monday.replace("T", " "), 1],
    ["the fallback window", undefined, 1],
    ["a blank selected window", "  ", 1],
  ])(
    "preserves rows and outbox when reading %s",
    async (_name, window, count) => {
      const before = snapshot();
      const notes = raw.exec("SELECT * FROM note");
      const outbox = raw.exec("SELECT * FROM sync_push_queue ORDER BY id");
      expect(outbox[0].values.length).toBeGreaterThan(0);

      const rows = await getPracticeList(db, "owner", "rep", 7, window);

      expect(rows).toHaveLength(count);
      expect(snapshot()).toEqual(before);
      expect(raw.exec("SELECT * FROM note")).toEqual(notes);
      expect(raw.exec("SELECT * FROM sync_push_queue ORDER BY id")).toEqual(
        outbox
      );
    }
  );

  it("reopens a nine-tune queue with duplicate overrides and its original draft", async () => {
    for (let index = 1; index < 9; index++) {
      const tune = `tune-${index}`;
      raw.run(
        "INSERT INTO tune (id, title, last_modified_at) VALUES (?, ?, ?)",
        [tune, tune, monday]
      );
      raw.run(
        "INSERT INTO repertoire_tune (tune_ref, repertoire_ref, last_modified_at) VALUES (?, 'rep', ?)",
        [tune, monday]
      );
      raw.run(
        `INSERT INTO daily_practice_queue (id, user_ref, repertoire_ref, tune_ref,
        window_start_utc, window_end_utc, bucket, order_index, snapshot_coalesced_ts, generated_at, last_modified_at)
        VALUES (?, 'owner', 'rep', ?, ?, ?, 1, ?, ?, ?, ?)`,
        [
          `entry-${index}`,
          tune,
          monday,
          thursday,
          index,
          monday,
          monday,
          monday,
        ]
      );
    }
    raw.run(`INSERT INTO tune_override (id, user_ref, tune_ref, title, deleted, last_modified_at) VALUES
      ('older', 'owner', 'tune', 'Older title', 0, '2026-11-17T09:00:00Z'),
      ('tie-a', 'owner', 'tune', 'Other title', 0, '2026-11-17 10:00:00'),
      ('tie-b', 'owner', 'tune', 'Selected title', 0, '2026-11-17T10:00:00Z'),
      ('deleted', 'owner', 'tune', 'Deleted title', 1, '2026-11-18T10:00:00Z'),
      ('foreign', 'other', 'tune', 'Foreign title', 0, '2026-11-19T10:00:00Z')`);
    const outbox = raw.exec("SELECT * FROM sync_push_queue ORDER BY id");
    const drafts = snapshot();
    await recreateViews(db);
    const rows = await getPracticeList(db, "owner", "rep", 7, monday);
    expect(rows).toHaveLength(9);
    expect(rows[0]).toMatchObject({
      queue_entry_id: "monday-entry",
      title: "Selected title",
      recall_eval: "good",
    });
    expect(snapshot()).toEqual(drafts);
    expect(raw.exec("SELECT * FROM sync_push_queue ORDER BY id")).toEqual(
      outbox
    );
  });

  it("isolates all queue overrides while Repertoire exposes the saved row", async () => {
    raw.run(
      `INSERT INTO daily_practice_queue (id, user_ref, repertoire_ref, tune_ref,
      window_start_utc, window_end_utc, bucket, order_index, snapshot_coalesced_ts,
      generated_at, last_modified_at)
      VALUES ('thursday-entry','owner','rep','tune',?,?,1,0,?,?,?)`,
      [thursday, "2026-11-27T00:00:00", thursday, thursday, thursday]
    );
    const [first] = await getPracticeList(db, "owner", "rep", 7, monday);
    const [later] = await getPracticeList(db, "owner", "rep", 7, thursday);
    expect(first).toMatchObject({
      queue_entry_id: "monday-entry",
      has_staged: 1,
      recall_eval: "good",
      note_private: "private text",
      purpose: "retain purpose",
      latest_practiced: "2026-11-22T22:30:00",
    });
    expect(later).toMatchObject({
      queue_entry_id: "thursday-entry",
      has_staged: 0,
      recall_eval: null,
      note_private: null,
      purpose: null,
      latest_practiced: null,
    });
    expect(
      raw.exec(`SELECT has_staged, recall_eval, note_private, purpose, latest_practiced, notes
      FROM practice_list_staged WHERE repertoire_id = 'rep'`)[0].values
    ).toEqual([[0, null, null, null, null, "Saved Notes-panel text"]]);
  });

  it("adds only the cleared entry's composite delete key to the outbox", () => {
    raw.run(
      `INSERT INTO daily_practice_queue (id,user_ref,repertoire_ref,tune_ref,window_start_utc,window_end_utc,bucket,order_index,snapshot_coalesced_ts,generated_at,last_modified_at)
      VALUES ('later','owner','rep','tune',?, ?,1,0,?,?,?)`,
      [thursday, "2026-11-27T00:00:00", thursday, thursday, thursday]
    );
    raw.run(`INSERT INTO table_transient_data (queue_entry_id,user_id,repertoire_id,tune_id,recall_eval,last_modified_at)
      VALUES ('later','owner','rep','tune','hard','2026-11-26T09:00:00')`);
    const before = Number(
      raw.exec("SELECT MAX(rowid) FROM sync_push_queue")[0].values[0][0]
    );
    clearPracticeEvaluationDraft(db, {
      queueEntryId: "later",
      userId: "owner",
      repertoireId: "rep",
      tuneId: "tune",
    });
    expect(
      raw.exec(
        `SELECT table_name,operation,json_extract(row_id,'$.queue_entry_id'),json_extract(row_id,'$.user_id'),json_extract(row_id,'$.repertoire_id'),json_extract(row_id,'$.tune_id') FROM sync_push_queue WHERE rowid > ${before}`
      )[0].values
    ).toEqual([
      ["table_transient_data", "DELETE", "later", "owner", "rep", "tune"],
    ]);
    expect(
      raw.exec(
        "SELECT queue_entry_id FROM table_transient_data WHERE user_id='owner' AND repertoire_id='rep'"
      )[0].values
    ).toEqual([["monday-entry"]]);
  });

  it("preserves drafts when no fallback queue exists", async () => {
    raw.run("UPDATE daily_practice_queue SET active = 0");
    const before = snapshot();
    const outbox = raw.exec("SELECT * FROM sync_push_queue ORDER BY id");

    expect(await getPracticeList(db, "owner", "rep")).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(raw.exec("SELECT * FROM sync_push_queue ORDER BY id")).toEqual(
      outbox
    );
  });
});

it("a catalog purge preserves a deselected tune with a queue or draft and still removes unreferenced tunes", async () => {
  raw.run("DELETE FROM repertoire_tune");
  raw.run(
    "INSERT OR IGNORE INTO genre(id,name,last_modified_at) VALUES ('old','Old',?)",
    [monday]
  );
  raw.run("UPDATE tune SET genre='old'");
  raw.run(
    "INSERT INTO tune(id,title,genre,last_modified_at) VALUES ('unused','Unused','old',?)",
    [monday]
  );
  raw.run("DELETE FROM sync_push_queue");
  const result = await purgeLocalCatalogForGenres(db, "owner", ["old"]);
  expect(result.tuneIds).toEqual(["unused"]);
  for (const [name, count] of [
    ["tune", 1],
    ["daily_practice_queue", 3],
    ["table_transient_data", 3],
    ["note", 1],
  ]) {
    expect(raw.exec(`select count(*) from ${name}`)[0].values[0][0]).toBe(
      count
    );
  }
  expect(raw.exec("select count(*) from sync_push_queue")[0].values[0][0]).toBe(
    0
  );
});

it("rolls back earlier purge statements and restores capture if the final tune delete is blocked", async () => {
  raw.run(
    "INSERT INTO genre(id,name,last_modified_at) VALUES ('old','Old',?)",
    [monday]
  );
  raw.run(
    "INSERT INTO tune(id,title,genre,last_modified_at) VALUES ('unused','Unused','old',?)",
    [monday]
  );
  raw.run(
    "INSERT INTO note(id,tune_ref,user_ref,note_text,last_modified_at) VALUES ('preserve','unused','owner','note',?)",
    [monday]
  );
  raw.run(
    "CREATE TRIGGER block_tune BEFORE DELETE ON tune BEGIN SELECT RAISE(ABORT,'Pending local edit: tune'); END"
  );
  const before = raw.exec("select id from sync_push_queue order by id");
  expectSqliteTriggerFailure('delete from "tune"');
  await expect(
    purgeLocalCatalogForGenres(db, "owner", ["old"])
  ).rejects.toThrow("Pending local edit: tune");
  expect(
    raw.exec("select note_text from note where id='preserve'")[0].values
  ).toEqual([["note"]]);
  expect(
    raw.exec("select disabled from sync_trigger_control")[0].values
  ).toEqual([[0]]);
  expect(raw.exec("select id from sync_push_queue order by id")).toEqual(
    before
  );
});
