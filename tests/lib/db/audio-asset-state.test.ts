import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { expect, it } from "vitest";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { updateAudioAssetState } from "@/lib/db/queries/media-assets";
import { applyMigrations } from "@/lib/services/test-schema-loader";

it("updates only the listener's live recording and skips an identical save", () => {
  const sqlite = new Database(":memory:");
  try {
    const connection = drizzle(sqlite);
    applyMigrations(connection);
    const db = connection as unknown as SqliteDatabase;
    sqlite.exec(`
      INSERT INTO user_profile (id,last_modified_at) VALUES ('owner','now');
      INSERT INTO tune (id,last_modified_at) VALUES ('song','now');
      INSERT INTO reference (id,url,tune_ref,user_ref,last_modified_at)
        VALUES ('r1','/a','song','owner','now'),('r2','/b','song','owner','now');
      INSERT INTO media_asset (id,reference_ref,user_ref,storage_path,original_filename,content_type,file_size_bytes,last_modified_at)
        VALUES ('a','r1','owner','/a','a.wav','audio/wav',100,'now'),
               ('b','r2','owner','/b','b.wav','audio/wav',100,'now');
    `);
    const target = { listenerId: "owner", assetId: "a", referenceId: "r1" };
    const merge = () => '{"positions":{"chosenStart":2,"playhead":5}}';
    expect(
      updateAudioAssetState(db, { ...target, listenerId: "other" }, merge, null)
    ).toBe("missing");
    expect(
      updateAudioAssetState(db, { ...target, assetId: "b" }, merge, null)
    ).toBe("missing");
    expect(updateAudioAssetState(db, target, merge, null)).toBe("updated");
    expect(updateAudioAssetState(db, target, merge, null)).toBe("unchanged");
    expect(
      sqlite
        .prepare(
          "SELECT id, regions_json, sync_version FROM media_asset ORDER BY id"
        )
        .all()
    ).toEqual([
      { id: "a", regions_json: merge(), sync_version: 2 },
      { id: "b", regions_json: null, sync_version: 1 },
    ]);
    sqlite.exec("UPDATE media_asset SET deleted=1 WHERE id='a'");
    expect(updateAudioAssetState(db, target, merge, null)).toBe("missing");
  } finally {
    sqlite.close();
  }
});
