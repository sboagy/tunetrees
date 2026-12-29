/** Local PostgreSQL 17 rehearsal. Every login, grant and fault injection rolls back. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { establishIdentity } from "oosync/worker/transaction-identity.ts";
import postgres from "postgres";
import { grantSql } from "../worker/scripts/prepare-role.mjs";

const db = postgres("postgresql://postgres:postgres@127.0.0.1:54322/postgres", {
  max: 1,
  prepare: false,
  onnotice: () => {},
});
const rollback = new Error("Rehearsal complete");
// The client pool is limited to one connection. Commit a read-only request,
// reject a mismatched subject, then prove the next request starts clean.
async function checkReuse() {
  const client = drizzle(db);
  const alice = randomUUID();
  const bob = randomUUID();
  async function request(userId, requested) {
    await client.transaction(async (tx) => {
      await tx.execute(sql`set transaction read only`);
      await establishIdentity(tx, "tunetrees_sync", {
        userId,
        anonymous: false,
      });
      const [state] = await tx.execute(sql`select current_user as role,
        current_setting('request.jwt.claim.sub') as subject,
        row_security_active('public.practice_record') as active`);
      assert.deepEqual(
        { ...state },
        { role: "tunetrees_sync", subject: userId, active: true }
      );
      await tx.execute(
        sql`select 1 from public.sync_get_user_profiles(${requested}::uuid,array[]::text[]) limit 1`
      );
    });
  }
  async function clean() {
    const [state] = await db`select current_user=session_user as restored,
      coalesce(current_setting('request.jwt.claim.sub',true),'')='' as cleared,
      coalesce(current_setting('request.jwt.claims',true),'')='' as no_claims`;
    assert.deepEqual(
      { ...state },
      { restored: true, cleared: true, no_claims: true }
    );
  }
  await request(alice, alice);
  await clean();
  await assert.rejects(
    request(bob, alice),
    (error) => (error.cause ?? error).code === "42501"
  );
  await clean();
  await request(bob, bob);
  await clean();
}
async function rehearse(fault, expected) {
  const login = `tt_rehearsal_${randomUUID().replaceAll("-", "")}`;
  const sql = grantSql.replaceAll("tunetrees_worker", login);
  try {
    await db.begin(async (tx) => {
      await tx.unsafe(`CREATE ROLE ${login} LOGIN NOINHERIT`);
      if (fault) await tx.unsafe(fault.replaceAll("test_login", login));
      try {
        await tx.unsafe(sql);
      } catch (error) {
        if (expected && error.message === expected) throw rollback;
        throw error;
      }
      assert.ok(!expected, "unsafe login accepted");
      await tx.unsafe(sql);
      // Supabase postgres is not a superuser. Check the temporary login's
      // permissions by name, then exercise the effective role separately.
      const [before] =
        await tx`select pg_has_role(${login}::name,'tunetrees_sync','SET') as can_set,
          has_table_privilege(${login}::name,'public.practice_record','SELECT') as inherited`;
      assert.equal(before.can_set, true);
      assert.equal(before.inherited, false);
      await tx`set local role tunetrees_sync`;
      const [after] =
        await tx`select current_user as role,row_security_active('public.practice_record') as rls`;
      assert.deepEqual({ ...after }, { role: "tunetrees_sync", rls: true });
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}
try {
  await checkReuse();
  console.log(
    "PASS transaction identity cleanup after commit and denied profile lookup"
  );
  await rehearse();
  await rehearse(
    "ALTER ROLE test_login CREATEDB",
    "worker role attributes or ownership"
  );
  await rehearse(
    "GRANT tunetrees_sync TO test_login WITH INHERIT TRUE",
    "worker role attributes or ownership"
  );
  await rehearse(
    "GRANT TRUNCATE ON public.practice_record TO test_login",
    "worker excessive privileges"
  );
  await rehearse(
    "GRANT SELECT ON public.user_profile TO test_login",
    "worker table isolation or trigger"
  );
  console.log(
    "PASS Worker grant, repeat deployment, role permissions, RLS and unsafe login rejection (rolled back)"
  );
} finally {
  await db.end();
}
