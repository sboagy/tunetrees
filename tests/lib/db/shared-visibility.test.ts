/** Exercises owner-scoped favorites and sharing with local SQLite and multiple users. */
import Database from "better-sqlite3";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { createNote, updateNote } from "../../../src/lib/db/queries/notes";
import {
  createReference,
  getFavoriteReferences,
  getReferencesByTune,
  updateReference,
} from "../../../src/lib/db/queries/references";
import { applyMigrations } from "../../../src/lib/services/test-schema-loader";

vi.mock("../../../src/lib/db/client-sqlite", () => ({
  persistDb: vi.fn(() => Promise.resolve()),
}));

const OWNER_ID = "00000000-0000-0000-0000-000000000001";
const OTHER_USER_ID = "00000000-0000-0000-0000-000000000002";
const TUNE_ID = "00000000-0000-0000-0000-000000000010";

let db: BetterSQLite3Database;
let sqlite: InstanceType<typeof Database>;

function seedUser(id: string) {
  sqlite
    .prepare(
      "INSERT OR IGNORE INTO user_profile (id, deleted, sync_version, last_modified_at, device_id) VALUES (?, 0, 1, ?, ?)"
    )
    .run(id, new Date().toISOString(), "test");
}

function seedTune() {
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO tune (id, title, private_for, deleted, sync_version, last_modified_at, device_id)
       VALUES (?, 'Shared Tune', NULL, 0, 1, ?, 'test')`
    )
    .run(TUNE_ID, new Date().toISOString());
}

beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite) as BetterSQLite3Database;
  applyMigrations(db);
  seedUser(OWNER_ID);
  seedUser(OTHER_USER_ID);
  seedTune();
});

afterEach(() => sqlite.close());

describe("shared visibility query helpers", () => {
  it("includes public references from other users while hiding their private references", async () => {
    const ownReference = await createReference(
      db as never,
      {
        tuneRef: TUNE_ID,
        url: "https://example.com/own",
        title: "Own",
      },
      OWNER_ID
    );

    const publicReference = await createReference(
      db as never,
      {
        tuneRef: TUNE_ID,
        url: "https://example.com/public",
        title: "Public",
        public: true,
      },
      OTHER_USER_ID
    );

    await createReference(
      db as never,
      {
        tuneRef: TUNE_ID,
        url: "https://example.com/private",
        title: "Private",
      },
      OTHER_USER_ID
    );

    sqlite
      .prepare(
        `INSERT INTO reference (id, url, tune_ref, user_ref, title, public, favorite, deleted, sync_version, last_modified_at, device_id)
         VALUES (?, ?, ?, NULL, ?, 0, 0, 0, 1, ?, 'test')`
      )
      .run(
        "00000000-0000-0000-0000-000000000099",
        "https://example.com/system",
        TUNE_ID,
        "System",
        new Date().toISOString()
      );

    const visibleReferences = await getReferencesByTune(
      db as never,
      TUNE_ID,
      OWNER_ID
    );

    expect(visibleReferences.map((reference) => reference.id)).toEqual(
      expect.arrayContaining([
        ownReference.id,
        publicReference.id,
        "00000000-0000-0000-0000-000000000099",
      ])
    );
    expect(
      visibleReferences.some(
        (reference) => reference.url === "https://example.com/private"
      )
    ).toBe(false);
  });

  it("preserves public flags for references and notes", async () => {
    const reference = await createReference(
      db as never,
      {
        tuneRef: TUNE_ID,
        url: "https://example.com/public",
        title: "Public",
        public: true,
      },
      OWNER_ID
    );
    expect(reference.public).toBe(1);

    const updatedReference = await updateReference(
      db as never,
      reference.id,
      {
        public: false,
      },
      OWNER_ID
    );
    expect(updatedReference?.public).toBe(0);

    const note = await createNote(db as never, {
      tuneRef: TUNE_ID,
      noteText: "Shared rehearsal cue",
      userRef: OWNER_ID,
      public: true,
    });
    expect(note.public).toBe(1);

    const updatedNote = await updateNote(db as never, note.id, {
      public: false,
    });
    expect(updatedNote?.public).toBe(0);
  });
});

describe("reference favorites", () => {
  let localDb: SqliteDatabase;
  beforeEach(() => {
    localDb = db as unknown as SqliteDatabase;
  });
  const save = (user: string, url: string, favorite = true) =>
    createReference(
      localDb,
      { tuneRef: TUNE_ID, url, favorite, refType: "audio" },
      user
    );

  it("replaces only this owner's favorite when an existing recording is marked", async () => {
    const first = await save(OWNER_ID, "https://example.org/first.mp3");
    const next = await save(OWNER_ID, "https://example.org/next.mp3", false);
    const other = await save(OTHER_USER_ID, "https://example.org/other.mp3");
    await updateReference(localDb, next.id, { favorite: true }, OWNER_ID);
    expect(getFavoriteReferences(localDb, OWNER_ID).get(TUNE_ID)?.id).toBe(
      next.id
    );
    expect(getFavoriteReferences(localDb, OTHER_USER_ID).get(TUNE_ID)?.id).toBe(
      other.id
    );
    expect(
      sqlite
        .prepare("SELECT favorite FROM reference WHERE id = ?")
        .get(first.id)
    ).toEqual({ favorite: 0 });
  });

  it("does not revive a previous favorite when the new one is unchecked", async () => {
    await save(OWNER_ID, "https://example.org/first.mp3");
    const next = await save(OWNER_ID, "https://example.org/next.mp3");
    await updateReference(localDb, next.id, { favorite: false }, OWNER_ID);
    expect(getFavoriteReferences(localDb, OWNER_ID).size).toBe(0);
  });

  it("ignores deleted entries and resolves older duplicate favorites deterministically", async () => {
    const first = await save(OWNER_ID, "https://example.org/first.mp3");
    const next = await save(OWNER_ID, "https://example.org/next.mp3", false);
    const removed = await save(
      OWNER_ID,
      "https://example.org/deleted.mp3",
      false
    );
    const edit = sqlite.prepare(
      "UPDATE reference SET favorite = 1, last_modified_at = ?, deleted = ? WHERE id = ?"
    );
    edit.run("2026-01-01T00:00:00Z", 0, first.id);
    edit.run("2026-01-02T00:00:00Z", 0, next.id);
    edit.run("2026-01-03T00:00:00Z", 1, removed.id);
    expect(getFavoriteReferences(localDb, OWNER_ID).get(TUNE_ID)?.id).toBe(
      next.id
    );
  });

  it("rejects edits to another listener's reference", async () => {
    const other = await save(OTHER_USER_ID, "https://example.org/other.mp3");
    expect(
      await updateReference(localDb, other.id, { favorite: false }, OWNER_ID)
    ).toBeUndefined();
    expect(getFavoriteReferences(localDb, OTHER_USER_ID).get(TUNE_ID)?.id).toBe(
      other.id
    );
  });
});
