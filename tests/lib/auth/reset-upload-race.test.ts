/** Exercise the two reset safety checks as uploads finish and new saves arrive. */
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
    CREATE TABLE sync_push_queue (id TEXT PRIMARY KEY NOT NULL);
    INSERT INTO sync_push_queue VALUES ('aa'), ('bb'), ('cc');
  `);
});
afterEach(() => sqlite.close());

it("allows acknowledged uploads to finish before confirmation and during shutdown", () => {
  const review = reviewLocalReset("owner", db);
  sqlite.exec("DELETE FROM sync_push_queue WHERE id = 'bb'");
  expect(() => assertResetReview(review, "owner", db)).not.toThrow();
  sqlite.exec("DELETE FROM sync_push_queue");
  expect(() => assertResetReview(review, "owner", db)).not.toThrow();
});

it("blocks an unreviewed edit even when the total number of uploads drops", () => {
  const review = reviewLocalReset("owner", db);
  sqlite.exec(`
    DELETE FROM sync_push_queue WHERE id IN ('aa','bb');
    INSERT INTO sync_push_queue VALUES ('dd');
  `);
  expect(() => assertResetReview(review, "owner", db)).toThrow(/New changes/);
});
