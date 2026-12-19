/** Exercise profile startup with real SQLite migrations, outbox triggers and simulated Worker replies. */
import { readFileSync } from "node:fs";
import { applyRemoteChangesToLocalDb, setSyncRuntime } from "@oosync/sync";
import type { Session } from "@supabase/supabase-js";
import {
  TABLE_REGISTRY,
  TABLE_SYNC_ORDER,
  TABLE_TO_SCHEMA_KEY,
} from "@sync-schema/table-meta";
import { drizzle } from "drizzle-orm/sql-js";
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getStorageConfig } from "@/lib/byos/provider-selection";
import {
  enableSyncTriggers,
  installSyncTriggers,
  suppressSyncTriggers,
} from "@/lib/db/install-triggers";
import * as localSchema from "@/lib/db/schema";
import {
  createProfileAnchor,
  prepareProfileUpload,
} from "@/lib/sync/profile-bootstrap";
import config from "../../../oosync.codegen.config.json";
import { getTestSqlite } from "../db/sqlite-wasm-test-utils";

let raw: SqliteRawDatabase;
let db: ReturnType<typeof drizzle>;
vi.mock("@/lib/db/client-sqlite", () => ({
  getSqliteInstance: async () => raw,
}));
const session = {
  access_token: "local",
  user: { id: "owner", email: "test@example.org" },
} as Session;
const destination = {
  version: 1,
  providerId: "google-drive",
  folderId: "abc",
  folderName: "Music",
};
const stamp = "2025-01-01T00:00:00Z";
const profile = {
  table: "user_profile",
  rowId: "owner",
  deleted: false,
  lastModifiedAt: stamp,
  data: {
    id: "owner",
    lastModifiedAt: stamp,
    avatarUrl: "avatar",
    byosProvider: "google-drive",
    byosStorageConfig: JSON.stringify(destination),
  },
};
const request = vi.fn<typeof fetch>();
const prepare = () => prepareProfileUpload(db, "owner", session, vi.fn());
const queued = () =>
  raw
    .exec("SELECT table_name FROM sync_push_queue ORDER BY rowid")[0]
    ?.values.flat() ?? [];

async function freshDatabase() {
  raw = (await getTestSqlite()).createDatabase();
  for (const file of config.browserSqlite.migrationFiles) {
    for (const statement of readFileSync(file.slice(1), "utf8").split(
      "--> statement-breakpoint"
    ))
      if (statement.trim()) raw.exec(statement);
  }
  installSyncTriggers(raw);
  db = drizzle(raw as never);
  setSyncRuntime({
    schema: {
      tableRegistry: TABLE_REGISTRY,
      tableSyncOrder: TABLE_SYNC_ORDER,
      tableToSchemaKey: TABLE_TO_SCHEMA_KEY,
    },
    localSchema,
    logger: console,
    getSqliteInstance: async () => raw,
    suppressSyncTriggers,
    enableSyncTriggers,
  });
  await createProfileAnchor(db, session.user);
}
beforeEach(async () => {
  vi.stubGlobal("fetch", request.mockReset());
  await freshDatabase();
});
afterEach(() => {
  raw.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function restore() {
  request.mockResolvedValueOnce(
    Response.json({ changes: [profile], syncedAt: stamp })
  );
  await prepare();
  expect(queued()).toEqual([]);
  await applyRemoteChangesToLocalDb({ localDb: db, changes: [profile] });
  expect(getStorageConfig(db, "owner")).toEqual(destination);
  expect(db.select().from(localSchema.userProfile).get()?.avatarUrl).toBe(
    "avatar"
  );
}

it("restores an existing account on a second device and again after database replacement", async () => {
  await restore();
  raw.close();
  await freshDatabase();
  await restore();
});

it("queues a genuinely missing parent for a new account with a starter repertoire", async () => {
  raw.run(
    "INSERT INTO repertoire (repertoire_id,user_ref,last_modified_at) VALUES ('rep','owner',?)",
    [stamp]
  );
  request.mockResolvedValueOnce(
    Response.json({ changes: [], syncedAt: stamp })
  );
  await prepare();
  expect(queued()).toEqual(["repertoire", "user_profile"]);
});

it("does not upload a stale profile to repair a pending child when the owner is on a later page", async () => {
  raw.run("UPDATE user_profile SET last_modified_at=? WHERE id='owner'", [
    stamp,
  ]);
  raw.run("DELETE FROM sync_push_queue");
  raw.run(
    "INSERT INTO repertoire (repertoire_id,user_ref,last_modified_at) VALUES ('rep','owner',?)",
    [stamp]
  );
  request
    .mockResolvedValueOnce(
      Response.json({
        changes: [{ ...profile, rowId: "other", data: { id: "other" } }],
        syncedAt: stamp,
        nextCursor: "more",
        syncStartedAt: stamp,
      })
    )
    .mockResolvedValueOnce(
      Response.json({ changes: [profile], syncedAt: stamp })
    );
  await prepare();
  expect(request).toHaveBeenCalledTimes(2);
  expect(queued()).toEqual(["repertoire"]);
});

it("leaves a failed lookup retryable without publishing the placeholder", async () => {
  request.mockRejectedValueOnce(new Error("offline"));
  await expect(prepare()).rejects.toThrow("offline");
  await restore();
});

it("keeps an intentional profile edit queued without a lookup", async () => {
  raw.run(
    "UPDATE user_profile SET name='Edited',last_modified_at=? WHERE id='owner'",
    [stamp]
  );
  await prepare();
  expect(request).not.toHaveBeenCalled();
  expect(queued()).toEqual(["user_profile"]);
});

it("places a missing profile in the first batch even with a full queue of dependent changes", async () => {
  raw.run(
    `
    WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n < 101)
    INSERT INTO repertoire (repertoire_id,user_ref,last_modified_at)
    SELECT 'r' || n, 'owner', ? FROM ids
  `,
    [stamp]
  );
  request.mockResolvedValueOnce(
    Response.json({ changes: [], syncedAt: stamp })
  );
  await prepare();
  expect(
    raw.exec(
      "SELECT table_name FROM sync_push_queue ORDER BY changed_at, rowid LIMIT 1"
    )[0].values
  ).toEqual([["user_profile"]]);
});

it("ignores a missing-profile response that arrives after the startup timeout", async () => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const timedOut = expect(prepare()).rejects.toThrow(
    "Profile lookup timed out"
  );
  await vi.advanceTimersByTimeAsync(30_000);
  await timedOut;
  finish(Response.json({ changes: [], syncedAt: stamp }));
  await vi.advanceTimersByTimeAsync(0);
  expect(queued()).toEqual([]);
});
