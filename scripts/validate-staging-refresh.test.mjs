/** Check validation with synthetic fields and an isolated psql stand-in. No network or vault. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "dotenv";
import {
  invitationCheckSql,
  resolveRefreshSettings,
  validateRefresh,
} from "./validate-staging-refresh.mjs";

const template = parse(readFileSync(".env.refresh.template"));
const invite = {
  id: randomUUID(),
  email: "Owner@example.org",
  method: "google",
};

function connection(user, ref) {
  const url = new URL(
    `postgresql://${user}@db.${ref}.supabase.co/postgres?sslmode=require`
  );
  url.password = randomUUID();
  return url.href;
}

function settings() {
  return {
    ...template,
    PRODUCTION_DATABASE_URL: connection("tt_refresh_reader", "source"),
    PRODUCTION_SUPABASE_URL: "https://source.supabase.co",
    STAGING_DATABASE_URL: connection("postgres", "target"),
    SUPABASE_URL: "https://target.supabase.co",
    ALICE_TEST_PASSWORD: randomUUID(),
    SUPABASE_SMTP_HOST: "smtp.resend.com",
    STAGING_INVITEES_JSON: JSON.stringify([invite]),
  };
}

test("resolve just the seven template references and report failed names without values", () => {
  const values = settings();
  const refs = new Map(
    Object.entries(template)
      .filter(([, ref]) => ref.startsWith("op://"))
      .map(([name, ref]) => [ref, values[name]])
  );
  assert.equal(refs.size, 7);
  const calls = [];
  const resolved = resolveRefreshSettings(template, (ref) => {
    calls.push(ref);
    return refs.get(ref);
  });
  assert.deepEqual(resolved, values);
  assert.deepEqual(calls.sort(), [...refs.keys()].sort());
  assert.throws(
    () =>
      resolveRefreshSettings(template, (ref) => {
        if (ref === template.PRODUCTION_DATABASE_URL)
          throw new Error(invite.email);
        if (ref === template.STAGING_INVITEES_JSON) return " ";
        if (ref === template.ALICE_TEST_PASSWORD) return ref;
        return refs.get(ref);
      }),
    {
      message:
        "Check these missing, empty or inaccessible refresh fields: PRODUCTION_DATABASE_URL, ALICE_TEST_PASSWORD, STAGING_INVITEES_JSON.",
    }
  );
});

test("invitation SQL only includes the normalized digest of personal accounts", () => {
  const accounts = new Map([
    [randomUUID(), { address: "tester@example.test", kind: "test" }],
  ]);
  assert.equal(invitationCheckSql(accounts), null);
  const address = invite.email.toLowerCase();
  accounts.set(invite.id, { address, kind: "google" });
  const sql = invitationCheckSql(accounts);
  assert.ok(
    sql.includes(
      createHash("sha256").update(`${invite.id}:${address}`).digest("hex")
    )
  );
  assert.ok(!sql.includes(invite.id));
  assert.doesNotMatch(sql, /@|auth\./);
  assert.match(sql, /EXCEPT\s+SELECT .*lower\(email\)/);
  assert.match(sql, /public\.user_profile WHERE deleted IS NOT TRUE/);
});

// Limit PATH to the temporary directory so even a regression cannot reach real clients.
function isolate(t, failAt) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "refresh-validation-")));
  const before = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => {
    process.env.PATH = before;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(
    join(dir, "psql"),
    `#!${process.execPath}
const fs = require("node:fs");
const file = __dirname + "/calls";
const args = process.argv.slice(2);
const path = args.at(-1);
const env = process.env;
const sql = fs.readFileSync(path === "-" ? 0 : path, "utf8");
const check = ok => { if (!ok) process.exit(88) };
check(args.includes("--no-password") && args.includes("--no-psqlrc"));
check(args.includes("--set=ON_ERROR_STOP=1"));
check(!env.OP_SERVICE_ACCOUNT_TOKEN && !env.STAGING_INVITEES_JSON && !env.ALICE_TEST_PASSWORD);
check(env.PGSSLMODE === "verify-full" && env.PGSSLROOTCERT.endsWith("/config/supabase-prod-ca-2021.crt"));
check(sql.startsWith("BEGIN READ ONLY;") || path.endsWith("check_refresh_reader.sql"));
check(sql.trimEnd().endsWith("ROLLBACK;"));
check(!/INSERT INTO|TRUNCATE TABLE|DELETE FROM|COPY |@/i.test(sql));
const history = sql.includes("supabase_migrations.schema_migrations");
if (history) {
  check(!sql.includes("LOCK TABLE"));
  check(sql.includes("Unexpected staging migration history"));
}
const step = path.endsWith("check_refresh_reader.sql") ? "reader" :
  history ? "history" :
  sql.includes("user_profile") ? "invite" : "connect";
fs.appendFileSync(file, env.PGUSER + " " + step + "\\n");
const count = fs.readFileSync(file, "utf8").trim().split("\\n").length;
if (count === ${failAt}) {
  console.error("synthetic private database error");
  process.exit(3);
}
`,
    { mode: 0o755 }
  );
  return () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
}

test("reject malformed or unsafe settings before any connection", async (t) => {
  isolate(t, 0);
  const values = settings();
  await assert.rejects(
    validateRefresh({ ...values, STAGING_INVITEES_JSON: "{" }),
    /JSON array/
  );
  await assert.rejects(
    validateRefresh({ ...values, SUPABASE_SMTP_HOST: "invalid" }),
    /SMTP_HOST/
  );
  await assert.rejects(
    validateRefresh({
      ...values,
      STAGING_DATABASE_URL: values.PRODUCTION_DATABASE_URL,
      SUPABASE_URL: values.PRODUCTION_SUPABASE_URL,
    }),
    /itself/
  );
  await assert.rejects(
    validateRefresh({
      ...values,
      PRODUCTION_DATABASE_URL: connection("postgres", "source"),
    }),
    /tt_refresh_reader/
  );
});

const calls = [
  "tt_refresh_reader connect",
  "postgres connect",
  "postgres history",
  "tt_refresh_reader reader",
  "tt_refresh_reader invite",
];
for (const [index, failure] of [
  null,
  "production connection",
  "staging connection",
  "staging migration history",
  "reader check",
  "confirm all invitations",
].entries()) {
  test(`read-only validation handles ${failure ?? "success"}`, async (t) => {
    const observed = isolate(t, index);
    const run = validateRefresh(settings());
    if (failure) {
      await assert.rejects(run, (error) => {
        assert.ok(error.message.includes(failure));
        assert.doesNotMatch(error.message, /private|@|postgresql:/);
        return true;
      });
    } else await run;
    assert.deepEqual(observed(), calls.slice(0, index || calls.length));
  });
}

// Never fall through to a real psql or reuse the runner's environment.
for (const [category, diagnostic] of [
  ["client missing or rejected by trusted PATH lookup", null],
  ["client failed to start", "missing interpreter"],
  ["DNS lookup failed", "could not translate host name"],
  ["network unreachable", "Network is unreachable"],
  ["connection refused", "Connection refused"],
  ["timeout", "timeout expired"],
  ["TLS verification failed", "certificate verify failed"],
  ["TLS hostname mismatch", "server certificate does not match host name"],
  ["cannot load CA certificate", "root certificate file does not exist"],
  ["authentication failed", "FATAL: password authentication failed for user"],
  ["unknown pooler tenant or user", "FATAL: Tenant or user not found"],
  ["unknown database", "FATAL: database fixture does not exist"],
  ["unclassified client failure", "unknown error"],
]) {
  test(`refresh reports only the safe category for ${category}`, async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "refresh-error-")));
    const before = process.env.PATH;
    t.after(() => {
      process.env.PATH = before;
      rmSync(dir, { recursive: true, force: true });
    });
    process.env.PATH = dir;
    const file = join(dir, "psql");
    if (diagnostic === "missing interpreter") {
      writeFileSync(file, `#!${dir}/missing\n`, { mode: 0o755 });
    } else if (diagnostic) {
      writeFileSync(
        file,
        `#!${process.execPath}
require("node:fs").readFileSync(0);
console.error("synthetic-private-value", process.env.PGPASSWORD);
console.error(${JSON.stringify(diagnostic)}, process.env.PGHOST);
process.exitCode = 2;
`,
        { mode: 0o755 }
      );
    }
    const output = [];
    const collect = (...args) => output.push(args.join(" "));
    t.mock.method(console, "log", collect);
    t.mock.method(console, "error", collect);
    const values = settings();
    await assert.rejects(validateRefresh(values), {
      message: `Cannot verify the production connection. Check the database URL, login, host and certificate. PostgreSQL: ${category}.`,
    });
    const logs = output.join("\n");
    assert.doesNotMatch(
      logs,
      /synthetic-private-value|supabase\.co|postgresql:|staging connection/
    );
    assert.ok(!logs.includes(new URL(values.PRODUCTION_DATABASE_URL).password));
  });
}
