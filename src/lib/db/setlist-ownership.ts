/** Upgrade both existing and newly replayed SQLite databases before trigger installation. */
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";

export function migrateSetlistOwnership(db: SqliteRawDatabase) {
  const columns = db.exec("PRAGMA table_info(setlist)")[0]?.values ?? [];
  // Staging clients may have already installed the earlier exclusive check.
  const exclusive = db.exec(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='setlist' AND instr(sql, 'CHECK ((group_ref IS NULL) <> (user_ref IS NULL))') > 0"
  )[0]?.values.length;
  if (
    !exclusive &&
    !columns.some((row) => row[1] === "group_ref" && row[3] === 1)
  )
    return;
  // 0018 added user_ref without relaxing the old program's group requirement.
  // Refuse an unexpected schema instead of dropping unknown data.
  const fields =
    "id,group_ref,name,description,deleted,created_at,sync_version,last_modified_at,device_id,user_ref".split(
      ","
    );
  if (
    columns.length !== fields.length ||
    columns.some((row, index) => row[1] !== fields[index]) ||
    db.exec(
      "SELECT 1 FROM setlist WHERE group_ref IS NULL AND user_ref IS NULL LIMIT 1"
    )[0]?.values.length
  ) {
    throw new Error(
      "Cannot migrate setlists with unknown columns or missing ownership"
    );
  }
  const foreignKeys = db.exec("PRAGMA foreign_keys")[0].values[0][0];
  db.run("PRAGMA foreign_keys=OFF");
  try {
    if (db.exec("PRAGMA foreign_keys")[0].values[0][0] !== 0)
      throw new Error("Setlist migration requires a separate transaction");
    db.run("BEGIN");
    try {
      db.run(`CREATE TABLE setlist_upgrade (
        id TEXT PRIMARY KEY NOT NULL,
        group_ref TEXT REFERENCES user_group(id) ON DELETE CASCADE,
        name TEXT NOT NULL, description TEXT,
        deleted INTEGER DEFAULT 0 NOT NULL, created_at TEXT NOT NULL,
        sync_version INTEGER DEFAULT 1 NOT NULL, last_modified_at TEXT NOT NULL,
        device_id TEXT, user_ref TEXT REFERENCES user_profile(id) ON DELETE CASCADE,
        CHECK (group_ref IS NOT NULL OR user_ref IS NOT NULL)
      )`);
      db.run("INSERT INTO setlist_upgrade SELECT * FROM setlist");
      db.run("DROP TABLE setlist");
      db.run("ALTER TABLE setlist_upgrade RENAME TO setlist");
      db.run("CREATE INDEX idx_setlist_group_ref ON setlist(group_ref)");
      db.run("CREATE INDEX idx_setlist_user_ref ON setlist(user_ref)");
      if (db.exec("PRAGMA foreign_key_check(setlist)")[0]?.values.length)
        throw new Error("Unresolved setlist owner");
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  } finally {
    if (foreignKeys) db.run("PRAGMA foreign_keys=ON");
  }
}
