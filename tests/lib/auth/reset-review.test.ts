import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { assertResetReview, reviewLocalReset } from "@/lib/sync/reset-review";

let sqlite: Database.Database;
let db: SqliteDatabase;
beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite) as unknown as SqliteDatabase;
  sqlite.exec(`
    CREATE TABLE sync_push_queue (id TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL);
    INSERT INTO sync_push_queue VALUES ('rating', 'in_progress'), ('note', 'failed');
  `);
});
afterEach(() => {
  sqlite.close();
});

it("rejects a new save replacing a confirmed upload while the count stays the same", () => {
  const reviewed = reviewLocalReset("owner", db);
  sqlite.exec(`
    DELETE FROM sync_push_queue WHERE id='rating';
    INSERT INTO sync_push_queue VALUES ('audio', 'pending');
  `);
  expect(() => assertResetReview(reviewed, "owner", db)).toThrow(/review/i);
});

it("allows retries of the same pending work", () => {
  const reviewed = reviewLocalReset("owner", db);
  sqlite.exec("UPDATE sync_push_queue SET status='pending'");
  expect(() => assertResetReview(reviewed, "owner", db)).not.toThrow();
});
