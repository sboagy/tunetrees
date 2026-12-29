// Exercise the deployed permissions in a rollback-only local transaction.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import postgres from "postgres";

const db = postgres({
  host: "127.0.0.1",
  port: 54322,
  database: "postgres",
  user: "postgres",
  password: "postgres",
  max: 1,
  connect_timeout: 5,
  prepare: false,
  onnotice: () => {},
});

const owner = randomUUID();
const avatar = `${owner}/test.png`;
const shared = randomUUID();
const personal = randomUUID();
const rollback = new Error("Discard synthetic fixtures");

async function checkFunctions(tx) {
  const functions = await tx`select proname, prosecdef,
    has_function_privilege('anon',oid,'execute') as signed_out,
    has_function_privilege('authenticated',oid,'execute') as signed_in,
    exists(select from unnest(proconfig) setting where setting like 'search_path=%') as fixed
    from pg_proc where pronamespace = 'public'::regnamespace order by proname`;
  assert.deepEqual(
    functions.filter((f) => !f.fixed).map((f) => f.proname),
    []
  );
  const privileged = functions.filter((f) => f.prosecdef);
  assert.deepEqual(
    privileged.filter((f) => f.signed_out).map((f) => f.proname),
    []
  );
  assert.deepEqual(
    privileged.filter((f) => f.signed_in).map((f) => f.proname),
    ["get_group_member_profiles", "search_group_member_profiles"]
  );
}

async function signIn(tx, id, guest = false) {
  const claims = JSON.stringify({
    sub: id,
    role: "authenticated",
    is_anonymous: guest,
  });
  await tx`select set_config('request.jwt.claim.sub',${id}, true),
    set_config('request.jwt.claims',${claims},true)`;
  await tx`set local role authenticated`;
}

async function checkAvatar(tx, expected) {
  const rows =
    await tx`select name from storage.objects where bucket_id='avatars' and name=${avatar}`;
  assert.equal(rows.length, expected);
}

async function denyCatalogWrite(tx) {
  await assert.rejects(
    tx.savepoint(
      (sql) => sql`insert into public.tune(id) values (${randomUUID()})`
    ),
    { code: "42501" }
  );
  const rows =
    await tx`update public.tune set title='unexpected' where id=${shared} returning id`;
  assert.equal(rows.length, 0);
}

async function checkWorker(tx) {
  await signIn(tx, owner);
  await tx`set local role tunetrees_sync`;
  await tx`set local search_path = ''`;
  for (const name of [
    "group_members",
    "user_groups",
    "setlists",
    "tune_sets",
  ]) {
    const rpc = tx(`sync_get_${name}`);
    await tx`select * from public.${rpc}(${owner},null,1,0)`;
  }
  for (const name of [
    "rhythm_patterns",
    "setlist_items",
    "tune_set_items",
    "user_notes",
    "user_references",
    "user_media_assets",
  ]) {
    const rpc = tx(`sync_get_${name}`);
    await tx`select * from public.${rpc}(${owner},array['ITRAD'],null,1,0)`;
  }
}

async function checkMembership(tx) {
  const group = randomUUID();
  await tx`insert into public.user_group(id,owner_user_ref,name) values (${group},${owner},'Advisor group')`;
  const lookup = async () => {
    const [row] =
      await tx`select public.is_group_member(${group},${owner}) as member,
      has_schema_privilege(current_user,'tunetrees_private','USAGE') as direct_access`;
    assert.equal(row.direct_access, false);
    return row.member;
  };
  assert.equal(await lookup(), true);
  await signIn(tx, randomUUID());
  assert.equal(await lookup(), false);
}

async function run(tx) {
  await checkFunctions(tx);
  await tx`insert into public.user_profile(id,name) values (${owner},'Advisor fixture')`;
  await tx`insert into public.tune(id) values (${shared})`;
  await tx`update public.sync_change_log set changed_at='2000-01-01' where table_name='tune'`;
  await tx`set local role anon`;
  assert.equal(
    (await tx`select id from public.tune where id=${shared}`).length,
    1
  );
  await denyCatalogWrite(tx);
  await signIn(tx, owner, true);
  await denyCatalogWrite(tx);
  await assert.rejects(
    tx.savepoint(
      (sql) =>
        sql`insert into public.tune(id,private_for) values (${personal},${owner})`
    ),
    { code: "42501" }
  );
  await signIn(tx, owner);
  await tx`insert into public.tune(id,private_for) values (${personal},${owner})`;
  await assert.rejects(
    tx.savepoint(
      (sql) =>
        sql`insert into public.sync_change_log(table_name,changed_at) values ('advisor_fixture',now())`
    ),
    { code: "42501" }
  );
  await tx`insert into storage.objects(bucket_id,name) values ('avatars',${avatar})`;
  await checkAvatar(tx, 1);
  await checkMembership(tx);
  await checkAvatar(tx, 0);
  await tx`select set_config('request.jwt.claim.sub','',true),
    set_config('request.jwt.claims','{}',true)`;
  await tx`set local role anon`;
  await checkAvatar(tx, 0);
  await tx`reset role`;
  assert.equal(
    (
      await tx`select table_name from public.sync_change_log where table_name='tune' and changed_at>'2000-01-01'`
    ).length,
    1
  );
  await checkWorker(tx);
  throw rollback;
}

try {
  await db.begin(run);
  assert.fail("Expected rollback");
} catch (error) {
  if (error !== rollback) throw error;
  console.log(
    "PASS advisor permissions, catalog, avatar, change log and sync RPCs"
  );
} finally {
  await db.end();
}
