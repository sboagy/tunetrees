/**
 * Exercise incremental sync in disposable local Postgres databases.
 * The restore test verifies fresh history and checkpoints. The performance
 * run measures response sizes and writer contention during queue changes.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { getTableColumns } from "drizzle-orm";
import postgres from "postgres";
import { dailyPracticeQueue } from "../worker/src/generated/schema-postgres.generated.ts";
import worker from "../worker/src/index.ts";
import {
  preRestoreSql,
  verifyRestoredSyncSql,
} from "./lib/incremental-restore.mjs";
import { databaseEnv } from "./lib/postgres-tools.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

const local = "postgresql://postgres:postgres@127.0.0.1:54322/";
const connect = (url) =>
  postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const admin = connect(`${local}postgres`),
  databases = [];
const owner = randomUUID(),
  other = randomUUID();
const legacy = `
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.sync_change_log(table_name text PRIMARY KEY,changed_at text NOT NULL);
CREATE TABLE public.daily_practice_queue(id uuid PRIMARY KEY,user_ref uuid NOT NULL,last_modified_at text, payload text);
CREATE TABLE public.table_transient_data(tune_id uuid,user_id uuid,repertoire_id uuid,queue_entry_id uuid,last_modified_at text,payload text,primary key(tune_id,user_id,repertoire_id,queue_entry_id));
CREATE FUNCTION public.sync_now_iso() RETURNS text LANGUAGE SQL AS $$SELECT clock_timestamp()::text$$;
CREATE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
INSERT INTO public.sync_change_log(table_name,changed_at) VALUES (tg_table_name,public.sync_now_iso()) ON CONFLICT(table_name) DO UPDATE SET changed_at=excluded.changed_at;
RETURN NULL;END$$;
CREATE TRIGGER trg_daily_practice_queue_sync AFTER INSERT OR UPDATE OR DELETE ON public.daily_practice_queue FOR EACH ROW EXECUTE FUNCTION public.touch();
CREATE TRIGGER trg_table_transient_data_sync AFTER INSERT OR UPDATE OR DELETE ON public.table_transient_data FOR EACH ROW EXECUTE FUNCTION public.touch();`;
async function fixture() {
  const name = `incremental_${randomUUID().replaceAll("-", "")}`;
  await admin.unsafe(`CREATE DATABASE ${name} TEMPLATE template0`);
  const url = local + name,
    db = connect(url);
  databases.push({ name, db });
  assert.equal((await db`select current_database() db`)[0].db, name);
  await db.unsafe(legacy);
  await db.unsafe(
    readFileSync(
      "supabase/migrations/20261214183000_incremental_delivery.sql",
      "utf8"
    )
  );
  return { url, db };
}
const secret = randomBytes(32).toString("hex");
const signed = [
  { alg: "HS256", typ: "JWT" },
  { sub: owner, exp: Math.floor(Date.now() / 1000) + 300 },
]
  .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
  .join(".");
const token =
  signed +
  "." +
  createHmac("sha256", secret).update(signed).digest("base64url");
const table = "daily_practice_queue";
async function pull(url, checkpoint, name = table, changes = []) {
  const body = JSON.stringify({
    schemaVersion: 1,
    changes,
    pullTables: [name],
    rowSync: {
      version: 2,
      tables: { [name]: { checkpoint } },
      uploadTables: changes.length ? [name] : [],
    },
  });
  const start = performance.now();
  const response = await worker.fetch(
    new Request("http://local.test/api/sync", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body,
    }),
    {
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_JWT_SECRET: secret,
      BYPASS_HYPERDRIVE: "true",
      DATABASE_URL: url,
    }
  );
  const result = await response.text();
  assert.equal(response.status, 200, result.slice(0, 250));
  const { tables, trackedPushConfirmed } = JSON.parse(result).rowSync;
  if (changes.length) assert.equal(trackedPushConfirmed[name], true);
  const page = tables[name];
  return {
    page,
    metrics: {
      ms: Math.round(performance.now() - start),
      bytes: Buffer.byteLength(result),
      gzip: gzipSync(result).length,
      requests: 1,
      rows: page.changes?.length,
      ids: page.ids?.length ?? 0,
    },
  };
}
async function checkpoint(db) {
  const [cp] =
    await db`select history_id "historyId",revision::text "after" from sync_change_log where table_name=${table}`;
  return cp;
}
async function restore() {
  const pgDump = resolveExecutable("pg_dump", process.env.PG_DUMP_EXECUTABLE);
  const psql = resolveExecutable("psql", process.env.PSQL_EXECUTABLE);
  const source = await fixture(),
    { db, url } = await fixture();
  await source.db`insert into daily_practice_queue(id,user_ref) values(gen_random_uuid(),${owner})`;
  await source.db`update daily_practice_queue set payload='imported'`;
  await db`insert into daily_practice_queue(id,user_ref) values(gen_random_uuid(),${owner})`;
  const before = await checkpoint(db);
  const dump = execFileSync(
    pgDump,
    [
      "--data-only",
      "--no-owner",
      "--no-acl",
      "-n",
      "public",
      "--exclude-table=public.sync_change_log",
      "--no-password",
    ],
    { encoding: "utf8", env: databaseEnv(source.url), stdio: "pipe" }
  );
  const load = (extra = "") =>
    execFileSync(
      psql,
      ["-X", "-v", "ON_ERROR_STOP=1", "-1", "-f", "-", "--no-password"],
      {
        env: databaseEnv(url),
        input: [preRestoreSql(), dump, extra, verifyRestoredSyncSql()].join(
          "\n"
        ),
        stdio: "pipe",
      }
    );
  assert.throws(() =>
    load(
      "ALTER TABLE public.daily_practice_queue DISABLE TRIGGER zz_oosync_stamp;"
    )
  );
  assert.deepEqual(await checkpoint(db), before);
  load();
  const after = await checkpoint(db);
  assert.notEqual(before.historyId, after.historyId);
  assert.equal(after.after, before.after);
  assert.equal((await pull(url, before)).page.error, "reconcile_required");
  assert.equal((await pull(url)).page.changes[0].data.payload, "imported");
  assert.deepEqual(
    (await pull(url, undefined, "table_transient_data")).page.changes,
    []
  );
  console.log(
    "PASS restored COPY, empty scope, capture validation, rollback and old checkpoint rejection"
  );
}
// Hold a test-only barrier after the Worker takes the log lock. Start a
// competing writer on an unrelated row, then time its completion from release.
async function writerWait(db, url) {
  // DELETE RETURNING projects the generated columns, even though the
  // synthetic read benchmarks only need the ID, owner, timestamp and payload.
  for (const col of Object.values(getTableColumns(dailyPracticeQueue))) {
    await db`alter table daily_practice_queue add column if not exists ${db(col.name)} text`;
  }
  const second = connect(url);
  const cp = await checkpoint(db);
  const [{ id }] =
    await db`select id from daily_practice_queue where user_ref=${owner} limit 1`;
  const [{ id: foreign }] =
    await db`select id from daily_practice_queue where user_ref=${other} limit 1`;
  const [{ pid }] = await db`select pg_backend_pid() pid`;
  const [{ pid: contender }] = await second`select pg_backend_pid() pid`;
  await db.unsafe(`create function pause_delete() returns trigger language plpgsql as $$
    begin perform pg_advisory_xact_lock(${pid}); return null; end$$;
    create trigger pause after delete on daily_practice_queue for each row execute function pause_delete()`);
  let finished = false;
  async function blockedBy(blocker) {
    const deadline = Date.now() + 10000;
    while (!finished && Date.now() < deadline) {
      const [waiting] =
        await db`select pid from pg_stat_activity where datname=current_database() and ${blocker}=any(pg_blocking_pids(pid))`;
      if (waiting) return waiting.pid;
    }
    throw new Error("Writer failed to reach the lock barrier");
  }
  await db`select pg_advisory_lock(${pid})`;
  const push = pull(url, cp, table, [
    {
      table,
      rowId: id,
      deleted: true,
      data: { id, userRef: owner },
      lastModifiedAt: "2020-01-01T00:00:00.000Z",
    },
  ]);
  let update;
  try {
    const workerPid = await Promise.race([
      blockedBy(pid),
      push.then(() => {
        throw new Error("No delete barrier");
      }),
    ]);
    update =
      second`update daily_practice_queue set payload='other' where id=${foreign}`.execute();
    assert.equal(await blockedBy(workerPid), contender);
    const release = performance.now();
    await db`select pg_advisory_unlock(${pid})`;
    const finish = await update;
    const ms = Math.round(performance.now() - release);
    assert.equal(finish.count, 1);
    assert.equal((await push).metrics.ids, 9998);
    console.log(
      "Competing writer from barrier release through commit (ms)",
      ms
    );
  } finally {
    finished = true;
    await db`select pg_advisory_unlock_all()`;
    await Promise.allSettled([push, update]);
    await second.end();
  }
}
async function measure() {
  const { db, url } = await fixture();
  await db`insert into daily_practice_queue(id,user_ref,payload,last_modified_at) select gen_random_uuid(),case when n<=10000 then ${owner}::uuid else ${other}::uuid end,repeat('q',900),'2020-01-01' from generate_series(1,12000) n`;
  await db`analyze daily_practice_queue`;
  const cp = await checkpoint(db);
  const idle = await pull(url, cp);
  assert.equal(idle.page.kind, "unchanged");
  assert.equal(idle.metrics.rows, 0);
  const [row] =
    await db`select id from daily_practice_queue where user_ref=${owner} limit 1`;
  await db`update daily_practice_queue set last_modified_at='2019-01-01' where id=${row.id}`;
  const edit = await pull(url, cp);
  assert.equal(edit.metrics.rows, 1);
  assert.equal(edit.page.ids, undefined);
  assert.ok(edit.metrics.bytes < 4096);
  const plans = [
    `select * from daily_practice_queue where user_ref='${owner}' and oosync_revision>${cp.after} order by oosync_revision,id limit 201`,
    `select id from daily_practice_queue where user_ref='${owner}'`,
    `select * from daily_practice_queue where user_ref='${owner}' order by id limit 201`,
    `select * from table_transient_data where user_id='${owner}' order by tune_id,user_id,repertoire_id,queue_entry_id limit 201`,
  ];
  for (const query of plans) {
    const [r] = await db.unsafe(
      `EXPLAIN (ANALYZE, BUFFERS,FORMAT JSON) ${query}`
    );
    const plan = r["QUERY PLAN"][0].Plan;
    console.log(
      "plan",
      plan["Node Type"],
      plan.Plans?.[0]?.["Node Type"],
      plan["Actual Rows"],
      plan["Shared Hit Blocks"]
    );
  }
  await db`delete from daily_practice_queue where id=${row.id}`;
  const removal = await pull(url, cp);
  assert.equal(removal.metrics.rows, 0);
  assert.equal(removal.metrics.ids, 9999);
  assert.ok(removal.metrics.bytes < 1048576);
  await writerWait(db, url);
  let totalBytes = 0,
    totalRows = 0;
  for (let n = 0; n < 50; n++) {
    await db`insert into table_transient_data values(gen_random_uuid(),${owner},gen_random_uuid(),gen_random_uuid(),'2020-01-01',repeat('x',950))`;
    const { metrics } = await pull(url, undefined, "table_transient_data");
    totalBytes += metrics.bytes;
    totalRows += metrics.rows;
  }
  assert.equal(totalRows, 1275);
  console.log("Worker spot check (uncompressed and gzip bytes)", {
    idle: idle.metrics,
    edit: edit.metrics,
    removal: removal.metrics,
    drafts: { totalBytes, totalRows },
  });
}
try {
  if (process.argv.includes("--perf")) await measure();
  else await restore();
} finally {
  for (const { name, db } of databases) {
    await db.end();
    await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
  await admin.end();
}
