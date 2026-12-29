/** @vitest-environment node */
/** Local Supabase -> signed Worker -> fresh SQLite, with no listening server. */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { applyRemoteChangesToLocalDb, setSyncRuntime } from "@oosync/sync";
import { drizzle } from "drizzle-orm/sql-js";
import { SignJWT } from "jose";
import postgres from "postgres";
import { expect, it } from "vitest";
import * as localSchema from "../../drizzle/schema-sqlite";
import config from "../../oosync.codegen.config.json";
import {
  TABLE_REGISTRY,
  TABLE_SYNC_ORDER,
  TABLE_TO_SCHEMA_KEY,
} from "../../shared/table-meta";
import {
  enableSyncTriggers,
  installSyncTriggers,
  suppressSyncTriggers,
} from "../../src/lib/db/install-triggers";
import { getTestSqlite } from "../../tests/lib/db/sqlite-wasm-test-utils";
import worker from "../../worker/src/handler";

const env = {
  DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  BYPASS_HYPERDRIVE: "true",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_JWT_SECRET: randomBytes(32).toString("hex"),
};
async function request(subject, anonymous, body) {
  const token = await new SignJWT({ is_anonymous: anonymous })
    .setSubject(subject)
    .setExpirationTime("5m")
    .setProtectedHeader({ alg: "HS256" })
    .sign(new TextEncoder().encode(env.SUPABASE_JWT_SECRET));
  return {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ schemaVersion: 1, ...body }),
  };
}
const url = "https://worker.invalid/api/sync";
it("does not route trailing-slash anonymous uploads around the restriction", async () => {
  const init = await request(randomUUID(), true, {
    changes: [{ table: "note", rowId: randomUUID(), deleted: true, data: {} }],
  });
  expect((await worker.fetch(new Request(url, init), env)).status).toBe(403);
  expect((await worker.fetch(new Request(`${url}/`, init), env)).status).toBe(
    404
  );
});

async function pull(subject, localDb, lastSyncAt) {
  const init = await request(subject, false, {
    changes: [],
    lastSyncAt,
    initialPageCount: 10,
    pullTables: ["user_profile", "plugin", "user_group", "group_member"],
  });
  const response = await worker.fetch(new Request(url, init), env);
  expect(response.status).toBe(200);
  const page = await response.json();
  expect(page.error).toBeFalsy();
  expect(page.nextCursor).toBeFalsy();
  const deferred = [];
  await applyRemoteChangesToLocalDb({
    localDb,
    changes: page.changes,
    deferForeignKeyFailuresTo: deferred,
  });
  expect(deferred.length).toBe(0);
}

it("downloads a public plugin and then a new membership with their required profile parents", async () => {
  const owner = randomUUID(),
    author = randomUUID(),
    member = randomUUID(),
    group = randomUUID(),
    plugin = randomUUID();
  const raw = (await getTestSqlite()).createDatabase();
  const db = postgres(env.DATABASE_URL, {
    max: 1,
    prepare: false,
    onnotice: () => {},
  });
  try {
    for (const path of config.browserSqlite.migrationFiles) {
      for (const statement of readFileSync(path.slice(1), "utf8").split(
        "--> statement-breakpoint"
      ))
        if (statement.trim()) raw.exec(statement);
    }
    raw.run("PRAGMA foreign_keys=ON");
    installSyncTriggers(raw);
    const localDb = drizzle(raw);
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
    await db.begin(async (tx) => {
      await tx`insert into public.user_profile(id,name,email,byos_storage_config) values
 (${owner},'Owner',null,null),(${author},'Author','author@example.invalid','private'),(${member},'Member','member@example.invalid',null)`;
      await tx`insert into public.plugin(id,user_ref,name,script,capabilities,is_public) values (${plugin},${author},'Fixture','','[]',true)`;
      await tx`insert into public.user_group(id,owner_user_ref,name) values (${group},${owner},'Band')`;
    });
    const [{ stamp }] = await db`select public.sync_now_iso() as stamp`;
    await pull(owner, localDb);
    expect(
      raw.exec(
        `SELECT name,email,byos_storage_config FROM user_profile WHERE id='${author}'`
      )[0]?.values
    ).toEqual([[null, null, null]]);
    expect(
      raw.exec(`SELECT user_ref FROM plugin WHERE id='${plugin}'`)[0]?.values
    ).toEqual([[author]]);
    expect(
      raw.exec(`SELECT id FROM user_profile WHERE id='${member}'`)[0].values
    ).toEqual([]);
    await db`insert into public.group_member(group_ref,user_ref,role) values (${group},${member},'member')`;
    const changed =
      await db`select table_name from public.sync_change_log where changed_at > ${stamp}`;
    expect(changed.map((r) => r.table_name)).toEqual(
      expect.arrayContaining(["user_profile", "user_group", "group_member"])
    );
    await pull(owner, localDb, stamp);
    expect(
      raw.exec(
        `SELECT p.email FROM group_member m JOIN user_profile p ON p.id=m.user_ref WHERE m.group_ref='${group}' AND m.user_ref='${member}'`
      )[0]?.values
    ).toEqual([["member@example.invalid"]]);
    expect(raw.exec("PRAGMA foreign_key_check")[0].values).toEqual([]);
  } finally {
    raw.close();
    try {
      await db.begin(async (tx) => {
        await tx`delete from public.group_member where group_ref=${group}`;
        await tx`delete from public.user_group where id=${group}`;
        await tx`delete from public.plugin where id=${plugin}`;
        await tx`delete from public.user_profile where id in (${owner},${member},${author})`;
      });
    } finally {
      await db.end();
    }
  }
});
