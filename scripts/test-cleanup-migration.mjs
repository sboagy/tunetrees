// Replay Phase E against isolated local schemas, including the production
// signatures from before the playlist-to-repertoire rename. Always roll back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { localFixtureSql } from "../e2e/helpers/practice-cleanup.ts";

const migration = readFileSync(
  new URL(
    "../supabase/migrations/20261228220000_disable_practice_cleanup_rpcs.sql",
    import.meta.url
  ),
  "utf8"
);
const rollback = new Error("Discard migration fixtures");

async function verify(tx, schema, first, second) {
  await tx.unsafe(`CREATE SCHEMA ${schema}`);
  if (first) {
    await tx.unsafe(`
      CREATE FUNCTION ${schema}.e2e_clear_practice_record(${first} uuid)
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN RETURN; END;$$;
      CREATE FUNCTION ${schema}.e2e_delete_practice_record_by_tunes(${second} uuid, tune_ids uuid[])
      RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN RETURN; END;$$;
    `);
  }
  const sql = migration
    .replaceAll("public.", `${schema}.`)
    .replaceAll("'public'::regnamespace", `'${schema}'::regnamespace`);
  await tx.unsafe(sql);
  await tx.unsafe(sql);
  const rows = await tx`SELECT proargnames, prosecdef,
    EXISTS (SELECT FROM pg_roles r WHERE r.rolname IN
      ('anon','authenticated','service_role','tunetrees_sync','tunetrees_worker')
      AND has_function_privilege(r.oid,p.oid,'EXECUTE')) AS allowed
    FROM pg_proc p WHERE pronamespace = ${schema}::regnamespace ORDER BY proname`;
  assert.deepEqual(
    rows.map((row) => row.proargnames),
    [
      [first ?? "target_repertoire"],
      [second ?? "target_repertoire", "tune_ids"],
    ]
  );
  assert.ok(rows.every((row) => !row.prosecdef && !row.allowed));
  for (const call of [
    "e2e_clear_practice_record(NULL::uuid)",
    "e2e_delete_practice_record_by_tunes(NULL::uuid,NULL::uuid[])",
  ]) {
    await assert.rejects(
      tx.savepoint((sp) => sp.unsafe(`SELECT ${schema}.${call}`)),
      { code: "42501", message: "Practice cleanup RPC disabled" }
    );
  }
}

const db = localFixtureSql();
try {
  await db.begin(async (tx) => {
    await verify(tx, "cleanup_legacy", "target_playlist", "target_playlist");
    await verify(
      tx,
      "cleanup_current",
      "target_repertoire",
      "target_repertoire"
    );
    await verify(tx, "cleanup_mixed", "target_playlist", "target_repertoire");
    await verify(tx, "cleanup_missing");
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log(
    "PASS cleanup migration on legacy, current, mixed and missing RPCs"
  );
} finally {
  await db.end();
}
