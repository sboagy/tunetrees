/** Exercise the Node fixture and database guards on synthetic rows. Always roll back. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  deleteFixtureHistory,
  localFixtureSql,
} from "../e2e/helpers/practice-cleanup.ts";
import { TEST_USERS } from "../e2e/helpers/test-users.ts";

const sql = localFixtureSql();
const rollback = new Error("rollback synthetic data");
const { alice, bob } = TEST_USERS;
const main = alice.repertoireId,
  extra = randomUUID(),
  other = randomUUID();
const a = randomUUID(),
  b = randomUUID();
const ids = Array.from({ length: 4 }, () => randomUUID());
let step = "prepare";
async function verify(tx) {
  for (const user of [alice, bob]) {
    await tx`INSERT INTO public.user_profile(id,name) VALUES (${user.userId},'Fixture') ON CONFLICT (id) DO NOTHING`;
  }
  await tx`INSERT INTO public.repertoire(repertoire_id,user_ref) VALUES
    (${main},${alice.userId}),(${extra},${alice.userId}),(${other},${bob.userId}) ON CONFLICT (repertoire_id) DO NOTHING`;
  await tx`INSERT INTO public.tune(id,private_for) VALUES (${a},${alice.userId}),(${b},${alice.userId})`;
  await tx`INSERT INTO public.practice_record(id,repertoire_ref,tune_ref,practiced) VALUES
    (${ids[0]},${main},${a},now()),(${ids[1]},${main},${b},now()),
    (${ids[2]},${extra},${a},now()),(${ids[3]},${other},${a},now())`;
  async function remaining(expected) {
    const rows =
      await tx`SELECT id FROM public.practice_record WHERE id=ANY(${ids}::uuid[])`;
    assert.deepEqual(
      rows.map((r) => r.id).sort(),
      expected.map((i) => ids[i]).sort()
    );
  }
  step = "RPC privileges and guard";
  const routines = await tx`SELECT p.prosecdef,
    EXISTS(SELECT FROM pg_roles r WHERE r.rolname IN
      ('anon','authenticated','service_role','tunetrees_sync','tunetrees_worker')
      AND has_function_privilege(r.oid,p.oid,'EXECUTE')) AS allowed
    FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
    AND p.proname IN ('e2e_clear_practice_record','e2e_delete_practice_record_by_tunes')`;
  assert.equal(routines.length, 2);
  assert.ok(routines.every((r) => !r.prosecdef && !r.allowed));
  // The function owner exercises the body even after EXECUTE has been revoked.
  for (const invoke of [
    (sp) => sp`SELECT public.e2e_clear_practice_record(${main})`,
    (sp) =>
      sp`SELECT public.e2e_delete_practice_record_by_tunes(${main},ARRAY[${a}::uuid])`,
  ]) {
    for (const actor of [
      "signed out",
      "owner",
      "guest",
      "other",
      "function owner",
    ]) {
      step = `RPC denial for ${actor}`;
      await assert.rejects(
        tx.savepoint(async (sp) => {
          if (actor === "signed out") await sp`SET LOCAL ROLE anon`;
          else if (actor !== "function owner") {
            const claims = {
              sub: actor === "other" ? bob.userId : alice.userId,
              is_anonymous: actor === "guest",
              role: "authenticated",
            };
            await sp`SELECT set_config('request.jwt.claims',${JSON.stringify(claims)},true)`;
            await sp`SET LOCAL ROLE authenticated`;
          }
          await invoke(sp);
        }),
        (e) =>
          e.code === "42501" &&
          (actor !== "function owner" ||
            e.message === "Practice cleanup RPC disabled")
      );
      await remaining([0, 1, 2, 3]);
    }
  }
  step = "scope checks";
  const selected = { kind: "tunes", user: alice, tuneIds: [a] };
  await deleteFixtureHistory(tx, { ...selected, tuneIds: [] });
  await assert.rejects(
    deleteFixtureHistory(tx, { ...selected, tuneIds: undefined }),
    /selection/
  );
  await assert.rejects(
    deleteFixtureHistory(tx, {
      ...selected,
      user: { ...alice, repertoireId: other },
    }),
    /owner/
  );
  await assert.rejects(
    deleteFixtureHistory(tx, {
      kind: "repertoire",
      user: alice,
      repertoireId: other,
    }),
    /repertoire/
  );
  await assert.rejects(
    deleteFixtureHistory(tx, {
      kind: "setup",
      repertoireIds: [extra, randomUUID()],
    }),
    /repertoire/
  );
  await assert.rejects(
    deleteFixtureHistory(tx, { kind: "setup", repertoireIds: null }),
    /batch/
  );
  await remaining([0, 1, 2, 3]);
  step = "rollback and normal deletion guard";
  await assert.rejects(
    tx.savepoint(async (sp) => {
      await deleteFixtureHistory(sp, selected);
      await remaining([1, 2, 3]);
      throw rollback;
    }),
    (e) => e === rollback
  );
  await remaining([0, 1, 2, 3]);
  await assert.rejects(
    tx.savepoint(async (sp) => {
      await sp`DELETE FROM public.practice_record WHERE id=${ids[0]}`;
    }),
    /Deleting from practice_record is not allowed/
  );
  step = "setup batch and user isolation";
  await assert.rejects(
    tx.savepoint(async (sp) => {
      await deleteFixtureHistory(sp, {
        kind: "setup",
        repertoireIds: [extra, other],
      });
      await remaining([0, 1]);
      throw rollback;
    }),
    (e) => e === rollback
  );
  await assert.rejects(
    tx.savepoint(async (sp) => {
      await deleteFixtureHistory(sp, { kind: "user", user: alice });
      await remaining([3]);
      throw rollback;
    }),
    (e) => e === rollback
  );
  await remaining([0, 1, 2, 3]);
  step = "temporary repertoire";
  await deleteFixtureHistory(tx, {
    kind: "repertoire",
    user: alice,
    repertoireId: extra,
  });
  await remaining([0, 1, 3]);
  throw rollback;
}
try {
  await assert.rejects(sql.begin(verify), (e) => e === rollback);
  const [state] =
    await sql`SELECT current_setting('app.allow_practice_record_delete',true) IS DISTINCT FROM 'on' AS guarded,
    NOT EXISTS(SELECT FROM public.practice_record WHERE id=ANY(${ids}::uuid[])) AS clean`;
  assert.ok(state.guarded && state.clean);
  console.log("PASS practice fixture isolation, rollback and deletion guard");
} catch (error) {
  console.error(
    "FAIL practice cleanup",
    step,
    error.code ?? error.actual?.code ?? "unexpected result"
  );
  process.exitCode = 1;
} finally {
  await sql.end();
}
