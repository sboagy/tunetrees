import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { expect, it } from "vitest";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { updateAudioAssetState } from "@/lib/db/queries/media-assets";
import { UnsavedAudioPosition } from "@/lib/media/audio-save-lifetime";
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
    // A trigger can fail after SQLite has changed the row and its outbox.
    // Both changes must roll back before sign-out may discard the position.
    sqlite.exec(`
      CREATE TRIGGER fail_after_audio_edit AFTER UPDATE ON media_asset BEGIN
        INSERT INTO sync_push_queue (id,table_name,row_id,operation,changed_at)
        VALUES ('failed-edit','media_asset',NEW.id,'update','now');
        SELECT RAISE(ABORT,'injected audio failure');
      END;
    `);
    const rejected = () => '{"positions":{"chosenStart":3,"playhead":6}}';
    expect(() =>
      updateAudioAssetState(db, target, rejected, null, true)
    ).toThrow(UnsavedAudioPosition);
    expect(() => updateAudioAssetState(db, target, rejected, null)).toThrow(
      "injected audio failure"
    );
    expect(
      sqlite
        .prepare(
          "SELECT sync_version, regions_json FROM media_asset WHERE id='a'"
        )
        .get()
    ).toEqual({ sync_version: 2, regions_json: merge() });
    expect(
      sqlite
        .prepare("SELECT count(*) FROM sync_push_queue WHERE id='failed-edit'")
        .pluck()
        .get()
    ).toBe(0);
    sqlite.exec("DROP TRIGGER fail_after_audio_edit");
    sqlite.exec("UPDATE media_asset SET deleted=1 WHERE id='a'");
    expect(updateAudioAssetState(db, target, merge, null)).toBe("missing");
  } finally {
    sqlite.close();
  }
});
