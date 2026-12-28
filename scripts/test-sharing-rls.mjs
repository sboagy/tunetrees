/**
 * Test group sharing and private practice under real local PostgreSQL policies.
 * Fixtures, including history, live only in one rolled-back transaction. No
 * Worker, service startup, Auth accounts or history cleanup bypass is needed.
 */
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
const alice = randomUUID();
const bob = randomUUID();
const admin = randomUUID();
const outsider = randomUUID();
const group = randomUUID();
const second = randomUUID();
const setlist = randomUUID();
const privateList = randomUUID();
const repertoire = randomUUID();
const history = randomUUID();
const tune = randomUUID();
const rollback = new Error("Discard synthetic fixtures");
let step = "create fixtures";

async function seed(tx) {
  await tx`insert into public.user_profile(id,name) values
    (${alice},'Owner'),(${bob},'Member'),(${admin},'Admin'),(${outsider},'Other')`;
  await tx`insert into public.user_group(id,owner_user_ref,name) values
    (${group},${alice},'Session'),(${second},${alice},'Band')`;
  await tx`insert into public.group_member(group_ref,user_ref,role) values
    (${group},${bob},'member'),(${group},${admin},'admin'),(${second},${bob},'member')`;
  await tx`insert into public.setlist(id,group_ref,name) values (${setlist},${group},'Shared')`;
  await tx`insert into public.setlist(id,user_ref,name) values (${privateList},${alice},'Private')`;
  await tx`insert into public.repertoire(repertoire_id,user_ref) values (${repertoire},${alice})`;
  await tx`insert into public.tune(id,private_for) values (${tune},${alice})`;
  await tx`insert into public.practice_record(id,repertoire_ref,tune_ref,practiced)
    values (${history},${repertoire},${tune},'2026-01-01')`;
}

async function asUser(tx, id) {
  const claims = JSON.stringify({
    sub: id,
    role: "authenticated",
    is_anonymous: false,
  });
  await tx`select set_config('request.jwt.claim.sub',${id}, true),
    set_config('request.jwt.claims',${claims},true)`;
  const [caller] =
    await tx`select auth.uid() as id, current_user as role, row_security_active('public.setlist') as active`;
  assert.deepEqual({ ...caller }, { id, role: "authenticated", active: true });
}

function ids(rows, expected) {
  assert.equal(rows.length, expected.length);
  assert.deepEqual(new Set(rows.map((row) => row.id)), new Set(expected));
}

async function lists(tx, id, expected) {
  ids(
    await tx`select id from public.sync_get_setlists(${id})
    where id in (${setlist},${privateList})`,
    expected
  );
}

async function membership(tx, id, expected) {
  const [snapshot] = await tx`select public.current_group_access() as access`;
  assert.equal(snapshot.access.subject, id);
  assert.deepEqual(new Set(snapshot.access.groups), new Set(expected));
  ids(
    await tx`select id from public.sync_get_user_groups(${id})
    where id in (${group},${second})`,
    expected
  );
}

async function verifyRestrictedRole(tx) {
  step = "restricted role grants and unfiltered private rows";
  await tx`reset role`;
  const authorTune = randomUUID();
  await tx`insert into public.tune(id,title,genre) values (${authorTune},${authorTune},'ITRAD')`;
  await tx`insert into public.note(tune_ref,user_ref,public) values (${authorTune},${alice},true)`;
  await tx`update public.user_profile set email='owner@example.invalid',phone='123',
    avatar_url='photo',byos_storage_config='private' where id=${alice}`;
  step = "legacy profile calls and restricted helper grants";
  ids(
    await tx`select id from public.sync_get_user_profiles(${alice},array[]::text[]) where id=${alice}`,
    [alice]
  );
  const direct =
    await tx`select rolname from pg_roles where rolname in ('anon','authenticated','tunetrees_sync')
    and has_function_privilege(rolname,'public.sync_profile_projection(uuid,text[],timestamptz,int,int)','EXECUTE')`;
  assert.equal(direct.length, 0);
  await tx`set local role service_role`;
  ids(
    await tx`select id from public.sync_get_user_profiles(${alice},array[]::text[]) where id=${alice}`,
    [alice]
  );
  await tx`reset role`;
  step = "restricted role grants and unfiltered private rows";
  await tx`set local role tunetrees_sync`;
  const [role] = await tx`select current_user as name,
    row_security_active('public.practice_record') as active,
    has_table_privilege(current_user,'public.practice_record','DELETE') as history_delete,
    exists(select from pg_class where relnamespace='public'::regnamespace and relkind='r' and
      has_table_privilege(current_user,oid,'TRUNCATE')) as can_truncate,
    exists(select from pg_namespace where nspname='cubefsrs' and
      has_schema_privilege(current_user,oid,'USAGE')) as cube`;
  assert.deepEqual(
    { ...role },
    {
      name: "tunetrees_sync",
      active: true,
      history_delete: false,
      can_truncate: false,
      cube: false,
    }
  );
  for (const id of [alice, bob, outsider]) {
    const claims = JSON.stringify({
      sub: id,
      role: "tunetrees_sync",
      is_anonymous: false,
    });
    await tx`select set_config('request.jwt.claim.sub',${id},true),set_config('request.jwt.claims',${claims},true)`;
    // Deliberately omit the Worker ownership filter.
    ids(
      await tx`select id from public.practice_record where id=${history}`,
      id === alice ? [history] : []
    );
    if (id !== alice)
      ids(
        await tx`update public.practice_record set quality=1 where id=${history} returning id`,
        []
      );
    const [profile] =
      await tx`select name,email,phone,avatar_url,byos_storage_config
      from public.sync_get_user_profiles(${id},array['ITRAD']) where id=${alice}`;
    assert.equal(profile.name, "Owner");
    assert.equal(
      profile.email,
      id === outsider ? null : "owner@example.invalid"
    );
    assert.equal(profile.phone, id === outsider ? null : "123");
    assert.equal(profile.avatar_url, id === outsider ? null : "photo");
    assert.equal(profile.byos_storage_config, id === alice ? "private" : null);
  }
  await tx`reset role`;
  await tx`set local role authenticated`;
}

async function run(tx) {
  await tx`set local lock_timeout = '3s'`;
  await tx`set local statement_timeout = '10s'`;
  await seed(tx);
  step = "directory privacy for registered and anonymous accounts";
  const guest = randomUUID();
  const label = randomUUID();
  await tx`insert into auth.users(id,is_anonymous) values (${outsider},false),(${guest},true)`;
  await tx`insert into public.user_profile(id,name) values (${guest},${label})`;
  await tx`update public.user_profile set name=${label},email='directory@example.invalid' where id=${outsider}`;
  await tx`set local role authenticated`;
  await asUser(tx, alice);
  const candidates =
    await tx`select id,email from public.search_group_member_profiles(${group},${label})`;
  ids(candidates, [outsider]);
  assert.equal(candidates[0].email, null);
  ids(
    await tx`select id from public.search_group_member_profiles(${group},'directory@example.invalid') where id=${outsider}`,
    []
  );
  await assert.rejects(
    tx.savepoint(
      async (save) =>
        save`insert into public.group_member(group_ref,user_ref,role) values (${group},${guest},'member')`
    ),
    { code: "42501" }
  );
  await asUser(tx, bob);
  ids(
    await tx`select id from public.search_group_member_profiles(${group},${label})`,
    []
  );
  await verifyRestrictedRole(tx);
  step = "owner can read personal history and both setlists";
  await asUser(tx, alice);
  await lists(tx, alice, [setlist, privateList]);
  ids(await tx`select id from public.practice_record where id=${history}`, [
    history,
  ]);

  step = "members can read the shared setlist without personal practice access";
  await asUser(tx, bob);
  await membership(tx, bob, [group, second]);
  await lists(tx, bob, [setlist]);
  ids(await tx`select id from public.get_group_member_profiles(${group})`, [
    alice,
    bob,
    admin,
  ]);
  ids(
    await tx`select id from public.user_profile where id in (${alice},${bob},${admin})`,
    [bob]
  );
  ids(
    await tx`select repertoire_id as id from public.repertoire where repertoire_id=${repertoire}`,
    []
  );
  ids(await tx`select id from public.practice_record where id=${history}`, []);
  ids(
    await tx`update public.practice_record set quality=1 where id=${history} returning id`,
    []
  );
  ids(
    await tx`update public.setlist set name='Unexpected' where id=${setlist} returning id`,
    []
  );

  step = "admin can maintain setlists but cannot manage memberships";
  await asUser(tx, admin);
  ids(
    await tx`update public.user_group set name='Unexpected' where id=${group} returning id`,
    []
  );
  ids(
    await tx`update public.setlist set name='Rehearsal' where id=${setlist} and name='Shared' returning id`,
    [setlist]
  );
  ids(
    await tx`update public.group_member set deleted=true where group_ref=${group} and user_ref=${bob} returning id`,
    []
  );

  step = "unrelated user cannot see the roster or group content";
  await asUser(tx, outsider);
  await membership(tx, outsider, []);
  await lists(tx, outsider, []);
  ids(await tx`select id from public.get_group_member_profiles(${group})`, []);

  step = "owner verifies persisted edits and removes one membership";
  await asUser(tx, alice);
  ids(
    await tx`select id from public.practice_record where id=${history} and quality is null`,
    [history]
  );
  ids(
    await tx`select id from public.setlist where id=${setlist} and name='Rehearsal'`,
    [setlist]
  );
  ids(
    await tx`update public.group_member set deleted=true where group_ref=${group}
    and user_ref=${bob} and not deleted returning user_ref as id`,
    [bob]
  );

  step = "complete membership refresh loses one path and retains the other";
  await asUser(tx, bob);
  await membership(tx, bob, [second]);
  await lists(tx, bob, []);
  ids(await tx`select id from public.get_group_member_profiles(${group})`, []);
  ids(await tx`select id from public.get_group_member_profiles(${second})`, [
    alice,
    bob,
  ]);

  step = "removing the last membership leaves no roster access";
  await asUser(tx, alice);
  ids(
    await tx`update public.group_member set deleted=true where group_ref=${second}
    and user_ref=${bob} and not deleted returning user_ref as id`,
    [bob]
  );
  await asUser(tx, bob);
  await membership(tx, bob, []);
  ids(await tx`select id from public.get_group_member_profiles(${second})`, []);
  throw rollback;
}

try {
  await db.begin(run);
  throw new Error("Expected fixture rollback");
} catch (error) {
  if (error === rollback) {
    console.log(
      "PASS group roles, private history and membership removal (rolled back)"
    );
  } else {
    const code = /^[A-Z0-9_]+$/.test(error.code ?? "") ? error.code : "failed";
    console.error(`FAIL ${step} (${code})`);
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
