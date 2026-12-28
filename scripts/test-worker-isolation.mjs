/** Local-only, in-process Worker requests with ephemeral identities. No listener. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import postgres from "postgres";
import worker from "../worker/src/handler.ts";

const url = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const db = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const key = randomBytes(32).toString("hex");
const owner = randomUUID(),
  member = randomUUID(),
  other = randomUUID();
const group = randomUUID(),
  createdGroup = randomUUID(),
  list = randomUUID(),
  personal = randomUUID();
const stamp = new Date().toISOString();
const tune = randomUUID(),
  repertoire = randomUUID(),
  entry = randomUUID();
let step = "fixtures";

async function sync(subject, changes = [], anonymous = false, valid = true) {
  const token = await new SignJWT({ is_anonymous: anonymous })
    .setSubject(subject)
    .setExpirationTime("5m")
    .setProtectedHeader({ alg: "HS256" })
    .sign(new TextEncoder().encode(valid ? key : "invalid"));
  return worker.fetch(
    new Request("https://worker.invalid/api/sync", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        changes,
        schemaVersion: 1,
        initialPageCount: 10,
        pullTables: anonymous
          ? ["genre"]
          : [
              "user_profile",
              "user_group",
              "group_member",
              "setlist",
              "daily_practice_queue",
            ],
        rpcParamOverrides: {
          sync_get_user_profiles: { p_user_id: owner },
          sync_get_setlists: { p_user_id: owner },
        },
      }),
    }),
    {
      DATABASE_URL: url,
      BYPASS_HYPERDRIVE: "true",
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_JWT_SECRET: key,
    }
  );
}

async function read(subject) {
  const response = await sync(subject);
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.ok(!page.error && !page.nextCursor);
  return page.changes;
}

function edit(id, groupRef, userRef, name) {
  return {
    table: "setlist",
    rowId: id,
    deleted: false,
    lastModifiedAt: stamp,
    data: {
      id,
      groupRef,
      userRef,
      name,
      deleted: false,
      createdAt: stamp,
      lastModifiedAt: stamp,
      syncVersion: 1,
    },
  };
}

async function verifyGroupCreation() {
  const change = {
    table: "user_group",
    rowId: createdGroup,
    deleted: false,
    lastModifiedAt: stamp,
    data: {
      id: createdGroup,
      ownerUserRef: owner,
      name: "Owner group",
      createdAt: stamp,
      lastModifiedAt: stamp,
      deleted: false,
      syncVersion: 1,
    },
  };
  assert.equal((await sync(owner, [change])).status, 200);
  const isCreatedGroup = (row) =>
    row.table === "user_group" && row.data.id === createdGroup;
  assert.ok((await read(owner)).some(isCreatedGroup));
  assert.ok(!(await read(other)).some(isCreatedGroup));
}

async function practiceQueue() {
  const change = {
    table: "daily_practice_queue",
    rowId: entry,
    lastModifiedAt: stamp,
    deleted: false,
    data: {
      id: entry,
      userRef: owner,
      tuneRef: tune,
      repertoireRef: repertoire,
      windowStartUtc: stamp,
      windowEndUtc: new Date(Date.parse(stamp) + 86400000).toISOString(),
      bucket: 1,
      orderIndex: 0,
      snapshotCoalescedTs: stamp,
      generatedAt: stamp,
      lastModifiedAt: stamp,
    },
  };
  assert.equal((await sync(owner, [change])).status, 200);
  const hasEntry = async (subject) =>
    (await read(subject)).some((row) => row.data.id === entry);
  assert.equal(await hasEntry(owner), true);
  assert.equal(await hasEntry(member), false);
  const removal = { ...change, deleted: true };
  assert.equal(
    (await sync(member, [{ ...removal, data: { id: entry, userRef: member } }]))
      .status,
    200
  );
  assert.equal(await hasEntry(owner), true);
  assert.equal((await sync(owner, [removal])).status, 200);
  assert.equal((await sync(owner, [removal])).status, 200);
  assert.equal(await hasEntry(owner), false);
}

try {
  await db.begin(async (tx) => {
    await tx`insert into public.user_profile(id,name,email,byos_storage_config) values
      (${owner},'Owner','band@example.invalid','private'),(${member},'Member',null,null),(${other},'Other',null,null)`;
    await tx`insert into public.user_group(id,owner_user_ref,name) values (${group},${owner},'Band')`;
    await tx`insert into public.group_member(group_ref,user_ref,role) values (${group},${member},'admin')`;
    await tx`insert into public.repertoire(repertoire_id,user_ref) values (${repertoire},${owner})`;
    await tx`insert into public.tune(id,private_for) values (${tune},${owner})`;
  });
  step = "group creation through the Worker and owner visibility";
  await verifyGroupCreation();
  step = "private practice queue upload, download and delete retry";
  await practiceQueue();
  step = "anonymous catalog and invalid signature";
  assert.equal((await sync(other, [], true)).status, 200);
  assert.equal((await sync(other, [], false, false)).status, 401);
  step = "anonymous upload";
  const change = edit(personal, null, owner, "Personal");
  assert.equal((await sync(owner, [change], true)).status, 403);
  step = "owner and admin uploads";
  assert.equal((await sync(owner, [change])).status, 200);
  assert.equal(
    (await sync(member, [edit(list, group, null, "Band list")])).status,
    200
  );
  const rows =
    await db`select id from public.setlist where id in (${personal},${list})`;
  assert.equal(rows.length, 2);
  step = "member projection";
  const shared = await read(member);
  const profile = shared.find(
    (row) => row.table === "user_profile" && row.data.id === owner
  )?.data;
  assert.equal(profile?.email, "band@example.invalid");
  assert.ok(!JSON.stringify(shared).includes("private"));
  assert.ok(shared.some((row) => row.data.id === list));
  assert.ok(!shared.some((row) => row.data.id === personal));
  step = "unrelated and owner reads";
  const unrelated = await read(other);
  assert.ok(
    !unrelated.some((row) =>
      [owner, member, list, personal, group].includes(row.data.id)
    )
  );
  assert.ok((await read(owner)).some((row) => row.data.id === personal));
  step = "removal";
  await db`update public.group_member set deleted=true where group_ref=${group} and user_ref=${member}`;
  assert.ok(
    !(await read(member)).some((row) =>
      [owner, list, group].includes(row.data.id)
    )
  );
  step = "former member write";
  const rejected = await sync(member, [
    edit(randomUUID(), group, null, "Unauthorized"),
  ]);
  assert.equal(rejected.ok, false);
  assert.match(await rejected.text(), /42501|row-level security/);
  const remaining =
    await db`select id from public.setlist where group_ref=${group}`;
  assert.deepEqual(
    remaining.map((row) => row.id),
    [list]
  );
  console.log(
    "PASS signed Worker uploads, profile projection, isolation and removal"
  );
} catch (error) {
  console.error("FAIL", step, error.code ?? "request failed");
  process.exitCode = 1;
} finally {
  try {
    await db.begin(async (tx) => {
      await tx`delete from public.daily_practice_queue where id=${entry}`;
      await tx`delete from public.repertoire where repertoire_id=${repertoire}`;
      await tx`delete from public.tune where id=${tune}`;
      await tx`delete from public.setlist where group_ref=${group} or id=${personal}`;
      await tx`delete from public.group_member where group_ref=${group}`;
      await tx`delete from public.user_group where id in (${group},${createdGroup})`;
      await tx`delete from public.user_profile where id in (${owner},${member},${other})`;
    });
  } finally {
    await db.end();
  }
}
